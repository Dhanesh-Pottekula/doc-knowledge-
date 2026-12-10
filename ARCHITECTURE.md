# ViralLens DocChat — Architecture Specification

## 1. Layered Architecture

- **Presentation (`frontend/`, Next.js App Router + Tailwind CSS on `:3000`):**
  - Single-origin `/api/*` rewrite + unbuffered SSE route handler (`/api/v1/chats/[convId]/messages`).
  - 3-panel workspace (`DocumentSidebar`, `ChatPanel`, `EvidenceDrawer`) + `SafeMarkdown` (raw HTML disabled, `img: () => null`).
- **Interface (`backend/src/api/`, Express TypeScript on `:4000`):**
  - Thin controllers, `authGuard` (`HttpOnly` `vl_session` JWT), Zod validation, `uploadGuard` (magic-byte + SHA-256 + 25MB limit), and standardized `errorHandler`.
- **Application Services (`backend/src/services/`):**
  - `AuthService` (`argon2id` + HS256 JWT)
  - `DocumentService` (stem-based conflict detection, atomic `v1 → v2` versioning, cascading hard delete)
  - `IngestionPipelineService` (bounded in-process queue + per-document `AbortController`)
  - `RagOrchestratorService` (query rewrite, hybrid search + RRF, rerank + abstention gates, 20-char SSE tail buffer)
  - `PromptSafetyService` (injection scanner, XML escaping, Spotlighting `^` datamarking, egress stripper)
  - `CitationVerifierService` (handle validation + 3-tier quote-to-span offset resolver)
- **Data & Gateways (`backend/src/repositories/`, `backend/src/gateways/`):**
  - `TenantTransactionManager` (`app_user` `NOBYPASSRLS` + `SET LOCAL app.current_user_id` under `FORCE ROW LEVEL SECURITY`)
  - `GroqLlmClient` (`GROQ_API_KEY` only: `openai/gpt-oss-20b` for live chat, `qwen/qwen3.8-27b` for query rewrite & overview)
  - `SidecarPdfParser`, `SidecarEmbeddingClient` (384d), `SidecarRerankerClient` talking to `ml-sidecar` (`:8001`)
  - `HierarchicalTableChunker` (header-repeating table splits + deterministic `table_summary` + linearized `table_rows`)
  - `LocalDiskStorage` (`storage/{userId}/{docId}/{verId}/`)
