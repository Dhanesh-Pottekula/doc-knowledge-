import io
import re
from typing import List, Dict, Any, Tuple, Optional
import fitz  # PyMuPDF
import pdfplumber
import pymupdf4llm


class EncryptedPdfError(Exception):
    """Raised when an uploaded PDF is password-protected or encrypted."""


class CorruptPdfError(Exception):
    """Raised when an uploaded PDF cannot be opened or parsed."""


def _clean_cell(cell: Optional[str]) -> str:
    if cell is None:
        return ""
    # Normalize internal newlines/spaces inside table cells so GFM Markdown stays single-line per row
    cleaned = re.sub(r"\s+", " ", str(cell)).strip()
    return cleaned.replace("|", "\\|")


def _rows_to_gfm(headers: List[str], rows: List[List[str]]) -> str:
    if not headers:
        return ""
    col_count = len(headers)
    header_line = "| " + " | ".join(headers) + " |"
    sep_line = "| " + " | ".join(["---"] * col_count) + " |"
    body_lines = []
    for row in rows:
        padded = (row + [""] * col_count)[:col_count]
        body_lines.append("| " + " | ".join(padded) + " |")
    return "\n".join([header_line, sep_line, *body_lines])


def _bbox_overlaps(
    b1: Tuple[float, float, float, float],
    b2: Tuple[float, float, float, float],
    margin: float = 2.0,
) -> bool:
    x0, y0, x1, y1 = b1
    tx0, ty0, tx1, ty1 = b2
    return not (
        x1 < tx0 - margin
        or x0 > tx1 + margin
        or y1 < ty0 - margin
        or y0 > ty1 + margin
    )


def _detect_hidden_text_on_page(page: fitz.Page) -> bool:
    """Detect suspicious white-on-white or tiny (<2pt) hidden text anomalies."""
    try:
        text_dict = page.get_text("dict")
    except Exception:
        return False

    for block in text_dict.get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                text = span.get("text", "").strip()
                if not text:
                    continue
                size = float(span.get("size", 10.0))
                color = int(span.get("color", 0))
                # Tiny font (< 2pt) or pure white text (0xFFFFFF)
                if size < 2.0 or color == 0xFFFFFF:
                    return True
    return False


def _estimate_body_font_size(doc: fitz.Document) -> float:
    sizes: List[float] = []
    for page in doc:
        try:
            text_dict = page.get_text("dict")
        except Exception:
            continue
        for block in text_dict.get("blocks", []):
            if block.get("type") != 0:
                continue
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    t = span.get("text", "").strip()
                    if len(t) >= 4:
                        sizes.append(float(span.get("size", 10.0)))
    if not sizes:
        return 10.5
    sizes.sort()
    return sizes[len(sizes) // 2]


def _extract_page_text_blocks(
    page: fitz.Page,
    table_bboxes: List[Tuple[float, float, float, float]],
    body_font_size: float,
) -> List[Dict[str, Any]]:
    """Extract non-table text blocks in reading order with heading/list/paragraph classification."""
    items: List[Dict[str, Any]] = []
    try:
        text_dict = page.get_text("dict")
    except Exception:
        return items

    for block in text_dict.get("blocks", []):
        if block.get("type") != 0:
            continue
        bbox = tuple(block.get("bbox", (0, 0, 0, 0)))
        if any(_bbox_overlaps(bbox, tb) for tb in table_bboxes):
            continue

        lines_text: List[str] = []
        max_font = 0.0
        is_bold = False
        for line in block.get("lines", []):
            span_strs: List[str] = []
            for span in line.get("spans", []):
                s_text = span.get("text", "")
                if s_text.strip():
                    sz = float(span.get("size", body_font_size))
                    if sz > max_font:
                        max_font = sz
                    flags = int(span.get("flags", 0))
                    if flags & 16:  # bold bit in PyMuPDF
                        is_bold = True
                span_strs.append(s_text)
            joined_line = "".join(span_strs).strip()
            if joined_line:
                lines_text.append(joined_line)

        full_text = "\n".join(lines_text).strip()
        if not full_text:
            continue

        # Classify block type
        is_short_single_line = len(full_text) <= 140 and "\n" not in full_text
        if (
            max_font >= body_font_size * 1.18
            and is_short_single_line
        ) or (is_bold and max_font >= body_font_size * 1.05 and len(full_text) <= 90 and "\n" not in full_text):
            btype = "heading"
            level = 1 if max_font >= body_font_size * 1.45 else 2
        elif re.match(r"^(\s*[-*•]|\s*\d+[.)])\s+", full_text):
            btype = "list"
            level = 0
        else:
            btype = "paragraph"
            level = 0

        items.append({
            "y0": bbox[1],
            "x0": bbox[0],
            "block_type": btype,
            "heading_level": level,
            "text": full_text,
        })

    return items


def extract_structured_pdf(pdf_bytes: bytes, filename: str) -> Dict[str, Any]:
    """Parse PDF bytes into structured blocks, GFM tables, section paths, and safety flags."""
    if not pdf_bytes:
        raise CorruptPdfError("Empty PDF file")

    try:
        fitz_doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    except Exception as exc:
        raise CorruptPdfError(f"Failed to open PDF '{filename}': {exc}") from exc

    if fitz_doc.is_encrypted:
        fitz_doc.close()
        raise EncryptedPdfError("Encrypted or password-protected PDFs are not supported.")

    page_count = len(fitz_doc)
    if page_count == 0:
        fitz_doc.close()
        raise CorruptPdfError("PDF contains zero pages.")

    body_font_size = _estimate_body_font_size(fitz_doc)
    unreadable_pages: List[int] = []
    hidden_text_pages: List[int] = []
    raw_blocks: List[Dict[str, Any]] = []
    section_stack: List[Tuple[int, str]] = []
    total_extracted_chars = 0

    try:
        # Touch pymupdf4llm version check / fallback capability for complex layouts if needed
        _ = pymupdf4llm.__name__
    except Exception:
        pass

    try:
        with pdfplumber.open(io.BytesIO(pdf_bytes)) as plumber_doc:
            for page_idx in range(page_count):
                page_num = page_idx + 1
                fitz_page = fitz_doc[page_idx]
                plumber_page = plumber_doc.pages[page_idx]

                if _detect_hidden_text_on_page(fitz_page):
                    hidden_text_pages.append(page_num)

                # Check scanned/image-only page heuristic
                plain_page_text = fitz_page.get_text("text").strip()
                total_extracted_chars += len(plain_page_text)
                has_images = len(fitz_page.get_images(full=False)) > 0
                if len(plain_page_text) < 30 and has_images:
                    unreadable_pages.append(page_num)

                # Extract tables via pdfplumber
                table_bboxes: List[Tuple[float, float, float, float]] = []
                page_items: List[Dict[str, Any]] = []

                found_tables = plumber_page.find_tables()
                is_borderless_fallback = False
                if not found_tables:
                    found_tables = plumber_page.find_tables(
                        table_settings={
                            "vertical_strategy": "text",
                            "horizontal_strategy": "text",
                            "min_words_vertical": 3,
                            "min_words_horizontal": 2,
                        }
                    )
                    is_borderless_fallback = True

                for tbl in found_tables:
                    bbox = tuple(float(v) for v in tbl.bbox)
                    raw_grid = tbl.extract()
                    if not raw_grid or len(raw_grid) < (3 if is_borderless_fallback else 2):
                        continue
                    cleaned_grid = [
                        [_clean_cell(c) for c in row]
                        for row in raw_grid
                        if any(c is not None and str(c).strip() != "" for c in row)
                    ]
                    if len(cleaned_grid) < (3 if is_borderless_fallback else 2):
                        continue
                    if is_borderless_fallback and len(cleaned_grid[0]) < 2:
                        continue

                    headers = cleaned_grid[0]
                    rows = cleaned_grid[1:]
                    gfm_text = _rows_to_gfm(headers, rows)
                    if not gfm_text:
                        continue

                    table_bboxes.append(bbox)
                    page_items.append({
                        "y0": bbox[1],
                        "x0": bbox[0],
                        "block_type": "table",
                        "heading_level": 0,
                        "text": gfm_text,
                        "table_headers": headers,
                        "table_rows": rows,
                    })

                # Extract non-table text blocks via PyMuPDF
                text_items = _extract_page_text_blocks(fitz_page, table_bboxes, body_font_size)
                page_items.extend(text_items)

                # Sort in reading order (top-to-bottom, left-to-right)
                page_items.sort(key=lambda item: (round(item["y0"], 1), round(item["x0"], 1)))

                for item in page_items:
                    if item["block_type"] == "heading":
                        lvl = item["heading_level"]
                        heading_title = item["text"]
                        section_stack = [s for s in section_stack if s[0] < lvl]
                        section_stack.append((lvl, heading_title))

                    current_section = " > ".join(s[1] for s in section_stack)

                    block_entry: Dict[str, Any] = {
                        "block_type": item["block_type"],
                        "page_start": page_num,
                        "page_end": page_num,
                        "section_path": current_section,
                        "text": item["text"],
                    }
                    if item["block_type"] == "table":
                        block_entry["table_headers"] = item["table_headers"]
                        block_entry["table_rows"] = item["table_rows"]

                    raw_blocks.append(block_entry)
    finally:
        fitz_doc.close()

    # Cross-Page Table Stitcher:
    # If Page N ends with a table and Page N+1 starts with a table having the same column count
    # (with no intervening heading), merge Page N+1's rows into Page N's table.
    stitched_blocks: List[Dict[str, Any]] = []
    for blk in raw_blocks:
        if (
            stitched_blocks
            and blk["block_type"] == "table"
            and stitched_blocks[-1]["block_type"] == "table"
            and blk["page_start"] == stitched_blocks[-1]["page_end"] + 1
            and len(blk.get("table_headers", [])) == len(stitched_blocks[-1].get("table_headers", []))
            and len(blk.get("table_headers", [])) > 0
        ):
            prev = stitched_blocks[-1]
            prev_headers = prev["table_headers"]
            curr_headers = blk["table_headers"]
            curr_rows = blk["table_rows"]

            # If the next page did NOT repeat the header row, treat curr_headers as a data row
            if [h.lower() for h in curr_headers] != [h.lower() for h in prev_headers]:
                prev["table_rows"].append(curr_headers)
            prev["table_rows"].extend(curr_rows)
            prev["page_end"] = blk["page_end"]
            prev["text"] = _rows_to_gfm(prev_headers, prev["table_rows"])
        else:
            stitched_blocks.append(blk)

    # Compute exact [char_start, char_end) offsets across the assembled document
    cursor = 0
    table_count = 0
    for blk in stitched_blocks:
        if blk["block_type"] == "table":
            table_count += 1
        text_len = len(blk["text"])
        blk["char_start"] = cursor
        blk["char_end"] = cursor + text_len
        cursor += text_len + 2  # "\n\n" separator

    is_fully_scanned = (
        total_extracted_chars < 50
        and len(unreadable_pages) == page_count
    ) or (total_extracted_chars < 30 and len(stitched_blocks) == 0)

    return {
        "page_count": page_count,
        "table_count": table_count,
        "unreadable_pages": unreadable_pages,
        "is_fully_scanned": is_fully_scanned,
        "hidden_text_pages": hidden_text_pages,
        "blocks": stitched_blocks,
    }
