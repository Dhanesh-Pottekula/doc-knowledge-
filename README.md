# ViralLens DocChat — Multi-Tenant, Table-Aware, Citation-Verified RAG Platform

A multi-tenant "Chat With Your Documents" RAG platform built from scratch in **TypeScript (Next.js App Router + Tailwind CSS frontend, Express backend)**, **PostgreSQL 17 + `pgvector >= 0.8.0`**, a lightweight **Python ONNX + PDF layout sidecar (`ml-sidecar`)**, and **Groq Cloud** (`GROQ_API_KEY` only).

---

## 1. How to Run

Only **one external API key** is required (`GROQ_API_KEY`). Embeddings (`BAAI/bge-small-en-v1.5`, 384-dim) and cross-encoder reranking (`Xenova/ms-marco-MiniLM-L-6-v2`) run locally on CPU inside `ml-sidecar`.

```bash
cp .env.example .env            # Paste your GROQ_API_KEY and a random JWT_SECRET
docker compose up --build       # Boots Postgres 17 + ml-sidecar + Express + Next.js
```

Open **`http://localhost:3000`**, sign up, drop a PDF/DOCX/MD/TXT, wait for `Ready`, and start chatting.

---

## 2. How It Works

| Service | Port | Responsibility |
| --- | --- | --- |
| **Next.js Frontend** | `3000` | Single-origin UI + `/api/*` proxy + unbuffered SSE route handler |
| **Express Backend** | `4000` | Auth (`argon2id` + `HttpOnly` JWT), Document lifecycle, Hybrid RAG, Groq SSE |
| **Python ML Sidecar** | `8001` | `PyMuPDF4LLM` + `pdfplumber` table/layout parsing, local 384d ONNX embeddings, local ONNX reranker |
| **PostgreSQL 17 + `pgvector`** | `5432` | Single ACID store with `FORCE ROW LEVEL SECURITY` (`app_user` `NOBYPASSRLS`) |

### End-to-End Pipeline
1. **Table-Aware Ingestion:** `pdfplumber` + `PyMuPDF` extract lossless GFM Markdown tables (stitching cross-page tables) and headings. `HierarchicalTableChunker` builds coherent `parent_chunks` (repeating table headers on oversized splits) and dual `child_chunks` (`table_summary` built deterministically + linearized `table_rows` + `prose_window`).
2. **Tenant-Isolated Hybrid Retrieval:** `TenantTransactionManager.runAsTenant(userId, fn)` sets `SET LOCAL app.current_user_id` under `FORCE RLS`. `ChunkRepository.hybridSearch` sets `SET LOCAL hnsw.iterative_scan = relaxed_order` and fuses Dense (`vector(384)`) + Sparse (`english || simple` `tsvector`) via **Reciprocal Rank Fusion (`k = 60`)**.
3. **Calibrated Reranking & Abstention Gates:** Top 20 RRF children are scored by `Xenova/ms-marco-MiniLM-L-6-v2` (sigmoid `[0, 1]`). If `0` hits or `topScore < RERANK_HARD_FLOOR` (`0.15`), the pipeline short-circuits before calling Groq.
4. **Sandboxed Prompt & Spotlighting:** Recent 6 conversation turns (tagging outdated/superseded turns with `[OUTDATED — DO NOT REUSE FACTS]`) and current-turn `<untrusted_source>` blocks are passed to `GroqLlmClient`, with `^` Spotlighting datamarking on injection-flagged chunks.
5. **Streaming Tail Buffer & Span Verification:** A 20-char sliding tail buffer hides `<citations_json>` during SSE streaming. `CitationVerifierService` drops hallucinated handles (`[S99]`), resolves `[highlight_start, highlight_end)` offsets via 3-tier matching, and triggers a post-LLM abstention if factual claims lack valid citations.
6. **Atomic Versioning & Hard Delete:** Uploading `v2` physically deletes `v1` `parent_chunks` (cascading `child_chunks` out of HNSW & GIN) in the same ACID transaction that flips `is_active`. Hard delete aborts active jobs, scrubs historical citation excerpts (`is_source_deleted = TRUE`), cascades DB rows, and unlinks disk files.

---

## 3. Engineering Decisions & Trade-Offs

- **Local ONNX Sidecar (`fastembed`) vs. External Embedding/Reranker APIs:** Running `bge-small-en-v1.5` (384d) and `ms-marco-MiniLM-L-6-v2` locally eliminates extra API keys, embedding rate limits, and network latency while keeping the backend 100% TypeScript. Trade-off: ~90 MB ONNX weights baked into the sidecar image.
- **PostgreSQL 17 `FORCE RLS` + `pgvector 0.8+` vs. Separate Vector DB:** Keeping documents, versions, chunks, vectors, FTS, and chat history in one ACID database guarantees atomic `v1 → v2` swaps and zero-residue cascading hard deletes without distributed two-phase commit bugs.
- **Deterministic Per-Table Summaries vs. Per-Table LLM Calls:** Building `table_summary` deterministically from section path, page range, headers, and sample row entries avoids burning Groq's 8K TPM rolling window on 40-page table-heavy PDFs and eliminates second-order prompt injection during chunking.

---

## 4. What We Chose NOT to Build (and Why)

- **OCR for Scanned Image PDFs:** Scanned pages (`chars < 30` with images) are explicitly detected and surfaced (`unreadable_pages` warning badge / `is_fully_scanned` failure) rather than silently returning empty results or pulling heavy Tesseract/GPU dependencies into v1.
- **Team / Org RBAC:** v1 enforces strict single-user tenant isolation via `user_id` + PostgreSQL `FORCE RLS`. Multi-user workspace sharing is a clean additive `workspace_id` policy migration later.
- **Redis / BullMQ:** Unnecessary operational complexity for single-node bounded ingestion (`concurrency = 2` with `AbortController`); `failOrphanedJobsOnBoot` safely recovers interrupted jobs on restart.
- **Canvas PDF Bounding-Box Drawing:** Replaced with deterministic character-offset highlighting (`[highlight_start, highlight_end)`) inside `EvidenceDrawer` plus authenticated `#page=N` PDF deep-linking.

---

## 5. Biggest Risks & One Concrete AI Mistake Caught

### Biggest Product Risks
1. **Subtle Factual Poisoning:** While imperative prompt injections and EchoLeak `![img](...)` exfiltration are blocked via Spotlighting and egress stripping, a malicious third-party PDF containing plausible-looking false numbers cannot be distinguished from truth by syntax alone.
2. **Scanned Exhibits Inside Hybrid PDFs:** A contract with native text on pages 1–10 and a scanned exhibit on page 11 will skip page 11; mitigated by surfacing the amber `OCR` warning badge in the UI and overview modal.
3. **Cross-Document Contradictions:** When querying multiple unpinned documents with conflicting terms, the model relies on rerank scores and multi-doc diversity floor; pinning specific documents via sidebar checkboxes provides deterministic scoping.

### One Concrete AI Mistake Caught During Development
During initial drafting, the versioning and filename matching logic only checked exact `normalized_filename` and only flipped `child_chunks.is_active = FALSE` on `v1 → v2` swaps. That caused two bugs: (1) renamed version uploads (`Policy_v2.pdf`, `Policy (1).pdf`) bypassed conflict detection and created duplicate documents, and (2) `v1` chunks lingered in the index and previous chat turns could still leak old numbers. We fixed this by adding `base_stem` normalization, physically executing `DELETE FROM parent_chunks WHERE version_id = $oldVerId` inside `activateVersionAtomically`, and tagging prior assistant turns referencing superseded/deleted docs with `[OUTDATED — DO NOT REUSE FACTS]`.

---

## 6. Unit Tests

```bash
cd backend && npm test
```
