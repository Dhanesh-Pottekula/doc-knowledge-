import mammoth from 'mammoth';
import type {
  IDocumentParser,
  ParsedBlock,
  ParsedDocument,
} from './parser.interface.js';

function stripTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function parseHtmlTable(tableHtml: string): {
  headers: string[];
  rows: string[][];
  gfm: string;
} | null {
  const rowMatches = Array.from(tableHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi));
  const grid: string[][] = [];

  for (const rm of rowMatches) {
    const rowContent = rm[1] ?? '';
    const cellMatches = Array.from(
      rowContent.matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)
    );
    const cells = cellMatches.map((cm) =>
      stripTags(cm[1] ?? '').replace(/\|/g, '\\|')
    );
    if (cells.some((c) => c.length > 0)) {
      grid.push(cells);
    }
  }

  if (grid.length < 2) return null;
  const headers = grid[0]!;
  const rows = grid.slice(1);
  const cols = headers.length;
  const gfmLines = [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => {
      const padded = [...r, ...Array(Math.max(0, cols - r.length)).fill('')].slice(0, cols);
      return `| ${padded.join(' | ')} |`;
    }),
  ];
  return { headers, rows, gfm: gfmLines.join('\n') };
}

export class DocxParser implements IDocumentParser {
  supports(mimeType: string): boolean {
    return (
      mimeType ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
  }

  async parse(buffer: Buffer): Promise<ParsedDocument> {
    const res = await mammoth.convertToHtml({ buffer });
    const html = res.value;

    const blocks: ParsedBlock[] = [];
    let sectionStack: Array<{ level: number; title: string }> = [];
    let tableCount = 0;
    let cursor = 0;

    const tokenRegex =
      /<(h[1-6]|p|ul|ol|table)[^>]*>([\s\S]*?)<\/\1>/gi;
    for (const match of html.matchAll(tokenRegex)) {
      const tag = (match[1] ?? '').toLowerCase();
      const inner = match[2] ?? '';

      if (tag === 'table') {
        const parsedTable = parseHtmlTable(inner);
        if (!parsedTable) continue;
        tableCount += 1;
        const sectionPath = sectionStack.map((s) => s.title).join(' > ');
        const len = parsedTable.gfm.length;
        blocks.push({
          block_type: 'table',
          page_start: 1,
          page_end: 1,
          section_path: sectionPath,
          char_start: cursor,
          char_end: cursor + len,
          text: parsedTable.gfm,
          table_headers: parsedTable.headers,
          table_rows: parsedTable.rows,
        });
        cursor += len + 2;
        continue;
      }

      const text = stripTags(inner);
      if (!text) continue;

      if (tag.startsWith('h')) {
        const level = parseInt(tag.slice(1), 10) || 1;
        sectionStack = sectionStack.filter((s) => s.level < level);
        sectionStack.push({ level, title: text });
        const sectionPath = sectionStack.map((s) => s.title).join(' > ');
        blocks.push({
          block_type: 'heading',
          page_start: 1,
          page_end: 1,
          section_path: sectionPath,
          char_start: cursor,
          char_end: cursor + text.length,
          text,
        });
        cursor += text.length + 2;
      } else {
        const sectionPath = sectionStack.map((s) => s.title).join(' > ');
        const blockType = tag === 'ul' || tag === 'ol' ? 'list' : 'paragraph';
        blocks.push({
          block_type: blockType,
          page_start: 1,
          page_end: 1,
          section_path: sectionPath,
          char_start: cursor,
          char_end: cursor + text.length,
          text,
        });
        cursor += text.length + 2;
      }
    }

    return {
      page_count: 1,
      table_count: tableCount,
      unreadable_pages: [],
      is_fully_scanned: blocks.length === 0,
      hidden_text_pages: [],
      blocks,
    };
  }
}
