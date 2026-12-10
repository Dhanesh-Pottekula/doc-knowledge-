# ViralLens DocChat — Engineering & AI Agent Rules (`CLAUDE.md`)

## Stack & Hard Constraints
- TypeScript (`strict: true`, ZERO `any` — use `unknown` + Zod) across `frontend/` (Next.js App Router + Tailwind CSS) and `backend/` (Express).
- Single ACID database: PostgreSQL 17 + `pgvector >= 0.8.0` (`vector(384)` + dual `english || simple` `tsvector`).
- Local Python sidecar (`ml-sidecar/`, port 8001) handles PDF layout/table parsing (`PyMuPDF4LLM` + `pdfplumber`), local 384-dim ONNX embeddings (`BAAI/bge-small-en-v1.5`), and local ONNX cross-encoder reranking (`Xenova/ms-marco-MiniLM-L-6-v2`).
- ONLY external API key required: `GROQ_API_KEY` (`https://api.groq.com/openai/v1`).
  - Live Chat SSE: `openai/gpt-oss-20b` (`reasoning_effort="low"`, read `message.content` only).
  - Background Helpers (query rewrite, table summary, doc overview, compaction): `qwen/qwen3.8-27b` (`reasoning_effort="none"`).
  - Eval Judge: `openai/gpt-oss-120b`.
- NEVER use ready-made "chat with your docs" templates or black-box SaaS RAG wrappers.
- NEVER commit `.env`, API keys, or uploaded binaries.

## Architecture & SOLID Rules
1. **Thin Controllers:** Express controllers ONLY parse cookies/Zod inputs, read `req.userId`, call a Service, and return DTOs or SSE streams. Zero business logic or raw SQL in controllers.
2. **Database-Enforced Multi-Tenancy:** Every tenant DB operation MUST run inside `TenantTransactionManager.runAsTenant(userId, fn)` using the restricted `app_user` role (`NOBYPASSRLS`) with `SET LOCAL app.current_user_id`. Never trust `userId` from request body or params.
3. **HNSW Iterative Scan:** Every vector similarity query MUST run `SET LOCAL hnsw.iterative_scan = relaxed_order` inside the tenant transaction so small tenants are never starved by large tenants.
4. **Zero Old-Version Leaks:** On `v1 -> v2` activation, physically `DELETE` old `parent_chunks` (cascading old `child_chunks`) inside the same ACID transaction that flips `is_active`, clear affected `compacted_summary`, and tag outdated historical chat turns in Block 2.
5. **Prompt Injection Defense:** Wrap all retrieved document text (both in chat AND in ingestion helpers) inside escaped `<untrusted_source>` / `<untrusted_document_content>` tags; apply Spotlighting `^` datamarking on flagged chunks; block raw HTML and external Markdown `![img](...)` in both backend and Next.js.
6. **Verified Citations:** Use short handles (`S1..S6`), 20-char SSE tail buffering for `<citations_json>`, deterministic handle + quote-to-span offset verification in `CitationVerifierService`, and mid-stream delete checks before saving citations.
7. **Git Hygiene:** Make small, logical commits after each completed phase—never one giant squashed commit.
