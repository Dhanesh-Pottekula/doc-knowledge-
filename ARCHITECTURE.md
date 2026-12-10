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
# `ARCHITECTURE.md` — ViralLens: Multi-Tenant "Chat With Your Documents" RAG Platform

Production-grade system architecture, PostgreSQL 3NF + Row-Level Security schema, OOP/SOLID class design, and end-to-end execution lifecycle for a multi-tenant, table-aware, citation-verified Retrieval-Augmented Generation (RAG) web application built from scratch in **TypeScript (Next.js + Tailwind CSS frontend, Express backend)**, **PostgreSQL 17 + `pgvector 0.8+**`, a lightweight **Python layout parser sidecar**, and a **Groq-first multi-provider AI gateway**.

---

## 1. System Mind Map & Layered Architecture

### 1.1 System Mind Map

```mermaid
mindmap
  root((ViralLens DocChat))
    Presentation["Presentation (Next.js + Tailwind :3000)"]
      AuthUI["Login & Signup Pages"]
      DocLibrary["Document Library\n(Live Stage Pills, v2 Badges, Upload New Version, Hard Delete)"]
      DocOverview["'What's Inside' Drawer\n(Summary, Topics, Injection Warnings)"]
      ChatWorkspace["Streaming SSE Chat\n(Safe Markdown, No External Images)"]
      EvidenceDrawer["Citation Evidence Inspector\n(Highlighted Span + PDF #page=N Jump)"]
    Interface["Interface Layer (Express TS :4000)"]
      AuthGuard["JWT HttpOnly Cookie Middleware"]
      ZodSchemas["Request / Param Validation"]
      UploadGuard["Magic-Byte & Size Validator"]
      ErrorMiddleware["Centralized DomainError → HTTP Mapper"]
      Controllers["Auth | Document | Chat | Health Controllers"]
    Services["Application Services (Use Cases)"]
      AuthService["Argon2id Hashing & JWT Sessions"]
      DocumentService["Upload, Conflict Check, Atomic v1→v2 Swap, Hard Delete"]
      IngestionPipeline["Async Job Queue + AbortController\n(Parse → Chunk → Safety Scan → Embed → Activate)"]
      RagOrchestrator["Rewrite → Hybrid Search → RRF → Rerank → Gate → Stream"]
      PromptSafety["Injection Tagger, XML Escaper, Spotlighting, Egress Stripper"]
      CitationVerifier["Handle Validation & Quote-to-Span Offset Resolver"]
      ChatCompactor["Async Background History Compaction (0ms Live Delay)"]
    DataAndGateways["Repositories & Gateways"]
      TenantTx["TenantTransactionManager\n(app_user + SET LOCAL app.current_user_id)"]
      Repos["User | Document | Version | Chunk | Chat Repos"]
      Parsers["DocumentParserRegistry\n(PyMuPDF4LLM/pdfplumber Sidecar, DOCX, MD, TXT)"]
      Chunker["HierarchicalTableChunker\n(Parent-Child + Dual Table Representation)"]
      AIGateway["Multi-Provider AI Adapters\n(Groq | Gemini | OmniRoute | Reranker)"]
      FileStorage["LocalDiskStorage (Isolated Tenant Prefixes)"]
    InfraAndEvals["Infrastructure & Verification"]
      Postgres["PostgreSQL 17 + pgvector 0.8+ + tsvector\n(FORCE RLS + HNSW Iterative Scan)"]
      ParserSidecar["Python Layout Parser Sidecar (:8001)"]
      EvalHarness["7-Scenario Adversarial Test Suite\n(Reuses Exact Production Services)"]

```

### 1.2 Layered Architecture Flowchart

```mermaid
flowchart TB
    subgraph Presentation["Presentation Layer — Next.js App Router + Tailwind (:3000)"]
        UI["Workspace UI<br/>(Auth | Doc Library + Versioning | Streaming Chat | Highlighted Evidence Drawer)"]
        APIClient["Typed API Client (lib/api.ts)<br/>REST + SSE Stream Consumer + Safe Markdown Renderer"]
        UI --> APIClient
    end

    subgraph Interface["Interface Layer — Express TypeScript (:4000) [Thin Adapters]"]
        MW["Middleware Pipeline<br/>AuthGuard (HttpOnly JWT) → ZodValidator → UploadMagicByteGuard → GlobalErrorHandler"]
        CTRL["Thin Controllers (Zero Business Logic / Zero SQL)<br/>AuthController | DocumentController | ChatController | HealthController"]
        MW --> CTRL
    end

    subgraph Application["Application / Service Layer [Use Cases & Orchestration]"]
        AUTH_S["AuthService"]
        DOC_S["DocumentService<br/>(Lifecycle, Conflict Detection, Atomic v1→v2, Hard Delete)"]
        ING_S["IngestionPipelineService<br/>(In-Process Queue + AbortRegistry)"]
        RAG_S["RagOrchestratorService<br/>(Hybrid RAG, Rerank, Abstention Gate, SSE Stream)"]
        SAFE_S["PromptSafetyService<br/>(Scanner, Spotlighting, Egress Blocker)"]
        CITE_S["CitationVerifierService<br/>(Handle Map + Exact/Fuzzy Span Resolver)"]
        COMP_S["ChatContextCompactor<br/>(Async Background Compaction)"]
    end

    subgraph Domain["Domain Layer [Pure Types, Invariants & Exceptions — Zero I/O]"]
        DOM["Entities, Enums, DTOs, Runtime State Types, Typed DomainError Hierarchy"]
    end

    subgraph DataAndGateways["Repository & Gateway Layer [DIP Interfaces + Concrete Adapters]"]
        TX["TenantTransactionManager<br/>(SET LOCAL app.current_user_id + RLS)"]
        REPO["Repositories (Scoped by TenantTransactionManager)<br/>UserRepo | DocumentRepo | VersionRepo | ChunkRepo | ChatRepo"]
        GW["Pluggable Gateways (Strategy / Adapter)<br/>DocumentParserRegistry | HierarchicalTableChunker | IFileStorage | ILLMProvider | IEmbeddingProvider | IRerankerProvider"]
    end

    subgraph Infra["Infrastructure & Sidecars"]
        PG[("PostgreSQL 17 + pgvector 0.8+ + tsvector<br/>(Single ACID Store · FORCE RLS · app_user Role)")]
        FS[("Isolated Binary Storage<br/>storage/{userId}/{docId}/{verId}/")]
        PY["Python Layout Parser Sidecar (:8001)<br/>(PyMuPDF4LLM + pdfplumber)"]
        AI["AI Providers (.env Routed)<br/>Groq (gpt-oss-20b/120b) | Gemini (3.5-flash-lite & embeddings) | OmniRoute | Reranker"]
    end

    subgraph Evals["Adversarial Verification Harness (backend/tests/evals/)"]
        HARNESS["7-Scenario Runner (Reuses Exact Services & Repos against Test DB)"]
    end

    APIClient -- "HTTPS REST + SSE" --> MW
    CTRL --> AUTH_S & DOC_S & RAG_S
    DOC_S --> ING_S
    RAG_S --> SAFE_S & CITE_S & COMP_S
    ING_S --> SAFE_S
    HARNESS --> AUTH_S & DOC_S & RAG_S

    AUTH_S & DOC_S & ING_S & RAG_S & SAFE_S & CITE_S & COMP_S --> DOM
    AUTH_S & DOC_S & ING_S & RAG_S & COMP_S --> TX
    TX --> REPO
    DOC_S & ING_S & RAG_S & COMP_S --> GW

    REPO --> PG
    GW --> FS & PY & AI

```

### 1.3 Why These Architectural Boundaries Exist

* **Zero Duplication (DRY):** Express controllers, the async ingestion worker, and the 7-scenario adversarial test harness all invoke the exact same `DocumentService`, `IngestionPipelineService`, `RagOrchestratorService`, `PromptSafetyService`, and `CitationVerifierService`. Next.js never touches PostgreSQL, raw disk paths, or AI API keys.
* **Dependency Inversion (DIP):** Services depend exclusively on TypeScript interfaces (`IDocumentParser`, `IFileStorage`, `ILLMProvider`, `IEmbeddingProvider`, `IRerankerProvider`) wired at a single composition root (`backend/src/config/container.ts`). Swapping Groq for OmniRoute, local disk for S3, or the Python sidecar for LlamaParse requires changing zero service logic.
* **Defense-in-Depth Isolation:** Tenant ownership is enforced at **three independent boundaries**: (1) `AuthGuard` extracts `req.userId` exclusively from a verified `HttpOnly` JWT cookie, (2) `TenantTransactionManager` executes `SET LOCAL app.current_user_id` inside every DB transaction, and (3) PostgreSQL `FORCE ROW LEVEL SECURITY` under the non-superuser `app_user` role blocks cross-tenant reads/writes even if a repository query omits `WHERE user_id = $1`.
* **Testability:** Every stage—parsing, table chunking, injection spotlighting, citation span resolution, and RAG orchestration—can be unit-tested with mocked gateways or integration-tested end-to-end against an isolated PostgreSQL test schema using the exact production services.

---

## 2. Database Schema & Data Contracts

### 2.1 Entity-Relationship Diagram (3NF Normalized)

```mermaid
erDiagram
    USERS ||--o{ DOCUMENTS : owns
    DOCUMENTS ||--o{ DOCUMENT_VERSIONS : versions
    DOCUMENT_VERSIONS ||--o{ PARENT_CHUNKS : contains
    PARENT_CHUNKS ||--o{ CHILD_CHUNKS : indexes
    USERS ||--o{ CONVERSATIONS : owns
    CONVERSATIONS ||--o{ MESSAGES : contains
    MESSAGES ||--o{ MESSAGE_CITATIONS : cites

    USERS {
        uuid id PK
        citext email UK
        text password_hash
        timestamptz created_at
    }

    DOCUMENTS {
        uuid id PK
        uuid user_id FK "RLS Enforced"
        text title
        text normalized_filename
        timestamptz created_at
        timestamptz updated_at
    }

    DOCUMENT_VERSIONS {
        uuid id PK
        uuid user_id FK "RLS Enforced"
        uuid document_id FK "ON DELETE CASCADE"
        int version_number
        text sha256_hash
        text original_filename
        text mime_type
        bigint file_size_bytes
        text storage_key
        text status "queued|parsing|chunking|embedding|ready|superseded|failed"
        boolean is_active "Partial UNIQUE per document_id"
        int page_count
        int table_count
        jsonb overview_json "Summary, topics, injection warnings"
        text error_message
        timestamptz created_at
        timestamptz activated_at
    }

    PARENT_CHUNKS {
        uuid id PK
        uuid user_id FK "RLS Enforced"
        uuid document_id FK "ON DELETE CASCADE"
        uuid version_id FK "ON DELETE CASCADE"
        int chunk_ordinal
        text chunk_type "text|table"
        int page_start
        int page_end
        text section_path
        int char_start
        int char_end
        text verbatim_text
        boolean injection_risk_flag
        jsonb safety_notes_json
        int token_count
    }

    CHILD_CHUNKS {
        uuid id PK
        uuid user_id FK "RLS Enforced"
        uuid document_id FK "ON DELETE CASCADE"
        uuid version_id FK "ON DELETE CASCADE"
        uuid parent_chunk_id FK "ON DELETE CASCADE"
        boolean is_active "Flipped atomically with document_versions"
        text child_kind "prose_window|table_summary|table_rows"
        text search_text "Contextual header + searchable text"
        vector_768 embedding "pgvector HNSW"
        tsvector fts_vector "GENERATED ALWAYS + GIN"
    }

    CONVERSATIONS {
        uuid id PK
        uuid user_id FK "RLS Enforced"
        text title
        text compacted_summary
        uuid compacted_up_to_message_id
        timestamptz created_at
        timestamptz updated_at
    }

    MESSAGES {
        uuid id PK
        uuid user_id FK "RLS Enforced"
        uuid conversation_id FK "ON DELETE CASCADE"
        text role "user|assistant"
        text content
        boolean is_abstention
        jsonb scoped_document_ids_json
        jsonb retrieval_telemetry_json
        timestamptz created_at
    }

    MESSAGE_CITATIONS {
        uuid id PK
        uuid user_id FK "RLS Enforced"
        uuid message_id FK "ON DELETE CASCADE"
        uuid document_id "Nullable on hard delete"
        uuid version_id "Nullable on hard delete"
        uuid parent_chunk_id "Nullable on hard delete"
        int citation_index
        text handle "S1..S8"
        text document_title
        int version_number
        int page_start
        text section_path
        text chunk_type "text|table"
        text quoted_span "Nulled on hard delete"
        int highlight_start
        int highlight_end
        text excerpt_snapshot "Nulled on hard delete"
        boolean is_source_deleted
    }

```

### 2.2 Complete Production PostgreSQL 17 + `pgvector 0.8+` SQL DDL

```sql
-- ============================================================================
-- Migration 001: Extensions, Roles, 3NF Schema, Indexes & FORCE RLS Policies
-- Executed by: db_migrator (table owner). Runtime API uses: app_user (NOBYPASSRLS).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS vector;   -- Requires pgvector >= 0.8.0 (iterative_scan)

-- Restricted runtime role (cannot bypass RLS even accidentally)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        CREATE ROLE app_user LOGIN PASSWORD 'change_me_in_env' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. USERS (Global auth table — queried via email/id only by AuthRepository)
-- ----------------------------------------------------------------------------
CREATE TABLE users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email           CITEXT NOT NULL UNIQUE,
    password_hash   TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. DOCUMENTS (Logical document container across versions)
-- ----------------------------------------------------------------------------
CREATE TABLE documents (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title               TEXT NOT NULL CHECK (char_length(trim(title)) > 0),
    normalized_filename TEXT NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 3. DOCUMENT_VERSIONS (Immutable physical upload + lifecycle state)
-- ----------------------------------------------------------------------------
CREATE TABLE document_versions (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id         UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    version_number      INTEGER NOT NULL CHECK (version_number >= 1),
    sha256_hash         TEXT NOT NULL CHECK (char_length(sha256_hash) = 64),
    original_filename   TEXT NOT NULL,
    mime_type           TEXT NOT NULL,
    file_size_bytes     BIGINT NOT NULL CHECK (file_size_bytes > 0),
    storage_key         TEXT NOT NULL UNIQUE,
    status              TEXT NOT NULL DEFAULT 'queued'
                        CHECK (status IN ('queued', 'parsing', 'chunking', 'embedding', 'ready', 'superseded', 'failed')),
    is_active           BOOLEAN NOT NULL DEFAULT FALSE,
    page_count          INTEGER NOT NULL DEFAULT 0 CHECK (page_count >= 0),
    table_count         INTEGER NOT NULL DEFAULT 0 CHECK (table_count >= 0),
    overview_json       JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_message       TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    activated_at        TIMESTAMPTZ,
    UNIQUE (document_id, version_number),
    CHECK (NOT is_active OR status = 'ready')
);

-- Invariant: At most ONE active version per logical document at any instant
CREATE UNIQUE INDEX uq_one_active_version_per_doc
    ON document_versions(document_id)
    WHERE is_active = TRUE;

-- ----------------------------------------------------------------------------
-- 4. PARENT_CHUNKS (Generation unit: coherent sections & intact GFM tables)
-- ----------------------------------------------------------------------------
CREATE TABLE parent_chunks (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id         UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    version_id          UUID NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
    chunk_ordinal       INTEGER NOT NULL CHECK (chunk_ordinal >= 0),
    chunk_type          TEXT NOT NULL CHECK (chunk_type IN ('text', 'table')),
    page_start          INTEGER NOT NULL CHECK (page_start >= 1),
    page_end            INTEGER NOT NULL CHECK (page_end >= page_start),
    section_path        TEXT NOT NULL DEFAULT '',
    char_start          INTEGER NOT NULL CHECK (char_start >= 0),
    char_end            INTEGER NOT NULL CHECK (char_end >= char_start),
    verbatim_text       TEXT NOT NULL CHECK (char_length(verbatim_text) > 0),
    injection_risk_flag BOOLEAN NOT NULL DEFAULT FALSE,
    safety_notes_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
    token_count         INTEGER NOT NULL CHECK (token_count > 0),
    UNIQUE (version_id, chunk_ordinal)
);

-- ----------------------------------------------------------------------------
-- 5. CHILD_CHUNKS (Retrieval unit: small prose windows + dual table children)
-- ----------------------------------------------------------------------------
CREATE TABLE child_chunks (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id         UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    version_id          UUID NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
    parent_chunk_id     UUID NOT NULL REFERENCES parent_chunks(id) ON DELETE CASCADE,
    is_active           BOOLEAN NOT NULL DEFAULT FALSE,
    child_kind          TEXT NOT NULL CHECK (child_kind IN ('prose_window', 'table_summary', 'table_rows')),
    search_text         TEXT NOT NULL CHECK (char_length(search_text) > 0),
    embedding           vector(768) NOT NULL,
    fts_vector          TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', search_text)) STORED
);

-- ----------------------------------------------------------------------------
-- 6. CONVERSATIONS, MESSAGES & VERIFIED MESSAGE_CITATIONS
-- ----------------------------------------------------------------------------
CREATE TABLE conversations (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title                       TEXT NOT NULL DEFAULT 'New Chat',
    compacted_summary           TEXT,
    compacted_up_to_message_id  UUID,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE messages (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id             UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role                        TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content                     TEXT NOT NULL,
    is_abstention               BOOLEAN NOT NULL DEFAULT FALSE,
    scoped_document_ids_json    JSONB,
    retrieval_telemetry_json    JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE message_citations (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id          UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    document_id         UUID,            -- Nulled on hard delete (no FK block)
    version_id          UUID,            -- Nulled on hard delete
    parent_chunk_id     UUID,            -- Nulled on hard delete
    citation_index      INTEGER NOT NULL CHECK (citation_index >= 1),
    handle              TEXT NOT NULL,
    document_title      TEXT NOT NULL,
    version_number      INTEGER NOT NULL CHECK (version_number >= 1),
    page_start          INTEGER NOT NULL CHECK (page_start >= 1),
    section_path        TEXT NOT NULL DEFAULT '',
    chunk_type          TEXT NOT NULL CHECK (chunk_type IN ('text', 'table')),
    quoted_span         TEXT,            -- Nulled on hard delete
    highlight_start     INTEGER,
    highlight_end       INTEGER,
    excerpt_snapshot    TEXT,            -- Nulled on hard delete
    is_source_deleted   BOOLEAN NOT NULL DEFAULT FALSE,
    CHECK (
        (is_source_deleted = TRUE AND quoted_span IS NULL AND excerpt_snapshot IS NULL)
        OR is_source_deleted = FALSE
    )
);

-- ----------------------------------------------------------------------------
-- 7. PERFORMANCE & RETRIEVAL INDEXES
-- ----------------------------------------------------------------------------
CREATE INDEX idx_documents_user_normname    ON documents(user_id, normalized_filename);
CREATE INDEX idx_versions_doc_created       ON document_versions(document_id, version_number DESC);
CREATE INDEX idx_parent_chunks_version      ON parent_chunks(version_id, chunk_ordinal);
CREATE INDEX idx_child_chunks_tenant_active ON child_chunks(user_id, is_active, document_id);
CREATE INDEX idx_child_chunks_parent        ON child_chunks(parent_chunk_id);
CREATE INDEX idx_child_chunks_fts_gin       ON child_chunks USING GIN (fts_vector);
CREATE INDEX idx_child_chunks_vec_hnsw      ON child_chunks USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);
CREATE INDEX idx_messages_conv_created      ON messages(conversation_id, created_at ASC);
CREATE INDEX idx_citations_document_id      ON message_citations(document_id) WHERE document_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 8. POSTGRESQL ROW-LEVEL SECURITY (FORCE RLS ON ALL TENANT TABLES)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION current_tenant_id() RETURNS UUID AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::UUID;
$$ LANGUAGE SQL STABLE;

DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'documents', 'document_versions', 'parent_chunks',
        'child_chunks', 'conversations', 'messages', 'message_citations'
    ]
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
        EXECUTE format(
            'CREATE POLICY tenant_isolation_%I ON %I
             USING (user_id = current_tenant_id())
             WITH CHECK (user_id = current_tenant_id());',
            tbl, tbl
        );
    END LOOP;
END $$;

GRANT USAGE ON SCHEMA public TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user;

```

#### Concurrency, Integrity & Computed vs. Stored Field Notes

* **Transaction-Scoped RLS & Pooling Safety:** Never use `SET app.current_user_id` (session-level) with a `pg.Pool`, because pooled connections are reused across users. `TenantTransactionManager` always runs `SELECT set_config('app.current_user_id', $1, true)` inside an explicit `BEGIN ... COMMIT` block so the tenant context clears automatically when the transaction ends.
* **HNSW Iterative Scan (`pgvector 0.8+`):** Standard HNSW stops after scanning `ef_search` (default 40) global neighbors; if User B owns 1,000 chunks and User A owns 3, User A can suffer zero-result starvation. Inside `ChunkRepository.hybridSearch`, we run `SET LOCAL hnsw.iterative_scan = relaxed_order` so PostgreSQL keeps walking the graph until `k = 25` rows matching `user_id` + `is_active = TRUE` are collected.
* **Intentional Controlled Denormalization (`child_chunks.is_active`):** Rather than joining `child_chunks → document_versions` during every HNSW scan, `child_chunks.is_active` is flipped inside the **exact same ACID transaction** as `document_versions.is_active` (protected by `uq_one_active_version_per_doc`).
* **Computed vs. Stored Fields:**
* `fts_vector` is a PostgreSQL `GENERATED ALWAYS ... STORED` column—automatically maintained on every insert, zero drift.
* `pdf_deep_link` (`/api/v1/documents/{docId}/versions/{verId}/file#page={pageStart}`) and `can_chat` (`readyDocumentCount > 0`) are **computed dynamically in DTO mappers**, never stored as brittle URLs or counters.
* On hard delete, the `CHECK` constraint on `message_citations` enforces at the database level that once `is_source_deleted = TRUE`, neither `quoted_span` nor `excerpt_snapshot` can retain a single byte of deleted text.



### 2.3 Concrete Sample JSON Payloads

#### A. Persisted Core Entity (`DocumentWithActiveVersionDTO`)

```json
{
  "id": "doc_8a1f4c10-2e3b-4c7a-9b11-1f8e2c90a111",
  "title": "Acme_MSA.pdf",
  "normalized_filename": "acme_msa.pdf",
  "created_at": "2026-12-10T10:15:00Z",
  "updated_at": "2026-12-10T14:22:18Z",
  "active_version": {
    "id": "ver_2b9c7e22-91ab-4d0e-8c12-4a7d91c0b222",
    "version_number": 2,
    "status": "ready",
    "is_active": true,
    "sha256_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "page_count": 38,
    "table_count": 6,
    "overview": {
      "summary_bullets": [
        "Master Services Agreement between Acme Corp and Client effective Jan 2026.",
        "Defines Tier 1–3 uptime SLAs and Q1–Q4 service credit schedules on page 14.",
        "Sets 30-day termination notice and $500,000 aggregate liability cap on page 29."
      ],
      "topics": ["SLA Penalties", "Pricing Tiers", "Termination", "Liability Cap"],
      "injection_warnings": []
    },
    "activated_at": "2026-12-10T14:22:18Z"
  },
  "version_history_count": 2
}

```

#### B. Runtime In-Memory State (Cleanly Separated From Persisted DB Records)

Never dump temporary streaming buffers, abort controllers, or handle lookup maps into database entities. Separate `RagTurnRuntimeState` (ephemeral RAM per request) from `PersistedAssistantMessage`:

```json
{
  "runtime_only": {
    "request_id": "req_91a7f0e4",
    "user_id": "usr_alice_01",
    "conversation_id": "conv_3319b0",
    "standalone_query": "What is the Q3 SLA penalty credit for Tier 2 Enterprise in Acme MSA?",
    "query_was_rewritten": true,
    "rerank_top_score": 0.914,
    "abstention_triggered_pre_llm": false,
    "handle_to_parent_map": {
      "S1": {
        "parent_chunk_id": "par_441",
        "document_id": "doc_8a1f4c10",
        "version_id": "ver_2b9c7e22",
        "version_number": 2,
        "page_start": 14,
        "injection_risk_flag": false
      }
    },
    "spotlighted_handles": [],
    "client_disconnected": false,
    "stage_timings_ms": {
      "rewrite_ms": 145,
      "embed_ms": 110,
      "hybrid_sql_ms": 28,
      "rerank_ms": 165,
      "llm_ttft_ms": 290,
      "verify_ms": 4
    }
  },
  "persisted_message_record": {
    "role": "assistant",
    "content": "Under the active Acme MSA (v2), Tier 2 Enterprise receives a **10% Q3 SLA penalty credit** with a **4-hour escalation window** [S1].",
    "is_abstention": false,
    "citations": [
      {
        "citation_index": 1,
        "handle": "S1",
        "document_title": "Acme_MSA.pdf",
        "version_number": 2,
        "page_start": 14,
        "section_path": "Section 4: Service Levels > 4.2 Enterprise SLA Credits",
        "chunk_type": "table",
        "quoted_span": "| Tier 2 Enterprise | 99.5% | 10% | 4 hours |",
        "highlight_start": 135,
        "highlight_end": 179,
        "pdf_deep_link": "/api/v1/documents/doc_8a1f4c10/versions/ver_2b9c7e22/file#page=14",
        "is_source_deleted": false
      }
    ]
  }
}

```

#### C. Standardized Error Envelopes (All Express Routes)

```json
{
  "error": {
    "code": "VERSION_CONFLICT",
    "message": "A document named 'Acme_MSA.pdf' already exists in your library.",
    "request_id": "req_7c14d90a",
    "details": {
      "existing_document_id": "doc_8a1f4c10-2e3b-4c7a-9b11-1f8e2c90a111",
      "current_active_version": 1,
      "allowed_modes": ["new_version", "separate_document"]
    }
  }
}

```

---

## 3. OOP & SOLID Class Design

### 3.1 Class Hierarchy Diagram

```mermaid
classDiagram
    %% DIP Interfaces (Gateways)
    class IFileStorage {
        <<interface>>
        +save(storageKey: string, buffer: Buffer) Promise~void~
        +createReadStream(storageKey: string) Promise~Readable~
        +deletePrefix(tenantDocPrefix: string) Promise~number~
    }
    class IDocumentParser {
        <<interface>>
        +supports(mimeType: string) boolean
        +parse(filePath: string, originalName: string) Promise~ParsedDocument~
    }
    class ILLMProvider {
        <<interface>>
        +complete(payload: LLMRequest) Promise~LLMResponse~
        +stream(payload: LLMRequest, signal?: AbortSignal) AsyncIterable~LLMStreamDelta~
    }
    class IEmbeddingProvider {
        <<interface>>
        +embedBatch(texts: string[], taskType: string) Promise~number[][]~
        +embedQuery(text: string) Promise~number[]~
    }
    class IRerankerProvider {
        <<interface>>
        +rerank(query: string, candidates: ChildCandidate[], topK: number) Promise~RankedChild[]~
    }

    %% Concrete Gateways
    class LocalDiskStorage
    class SidecarPdfParser
    class DocxParser
    class PlainTextParser
    class DocumentParserRegistry {
        -parsers: IDocumentParser[]
        +resolve(mimeType: string) IDocumentParser
    }
    class OpenAICompatibleLLMClient {
        +complete(payload) Promise~LLMResponse~
        +stream(payload, signal) AsyncIterable~LLMStreamDelta~
    }
    class GeminiLLMClient
    class GeminiEmbeddingClient
    class CrossEncoderRerankerClient
    class LlmFallbackRerankerClient
    class HierarchicalTableChunker {
        -helperLlm: ILLMProvider
        +buildHierarchy(docMeta, parsedDoc, signal) Promise~ChunkHierarchy~
    }

    IFileStorage <|.. LocalDiskStorage
    IDocumentParser <|.. SidecarPdfParser
    IDocumentParser <|.. DocxParser
    IDocumentParser <|.. PlainTextParser
    DocumentParserRegistry o-- IDocumentParser
    ILLMProvider <|.. OpenAICompatibleLLMClient
    ILLMProvider <|.. GeminiLLMClient
    IEmbeddingProvider <|.. GeminiEmbeddingClient
    IRerankerProvider <|.. CrossEncoderRerankerClient
    IRerankerProvider <|.. LlmFallbackRerankerClient

    %% Tenant Transaction & Repositories
    class TenantTransactionManager {
        -pool: Pool
        +runAsTenant~T~(userId: string, fn: (client) => Promise~T~) Promise~T~
        +runSystem~T~(fn: (client) => Promise~T~) Promise~T~
    }
    class BaseRepository {
        <<abstract>>
        #query~R~(client: PoolClient, sql: string, params: unknown[]) Promise~R[]~
    }
    class UserRepository {
        +create(client, email, hash) Promise~User~
        +findByEmail(client, email) Promise~User | null~
    }
    class DocumentRepository {
        +listWithActiveVersions(client) Promise~DocumentWithActiveVersion[]~
        +findByNormalizedFilename(client, normName) Promise~Document | null~
        +create(client, userId, title, normName) Promise~Document~
        +hardDelete(client, docId) Promise~boolean~
    }
    class DocumentVersionRepository {
        +createPending(client, input) Promise~DocumentVersion~
        +updateStage(client, versionId, status, err?) Promise~void~
        +activateVersionAtomically(client, docId, newVersionId, stats) Promise~void~
        +getForDownload(client, docId, versionId) Promise~DocumentVersion | null~
    }
    class ChunkRepository {
        +bulkInsertHierarchy(client, parents, children) Promise~void~
        +hybridSearch(client, queryVec, queryText, scopeDocIds?, limit?) Promise~HybridCandidate[]~
        +fetchParentsByIds(client, parentIds) Promise~ParentChunkWithMeta[]~
    }
    class ChatRepository {
        +createConversation(client, userId, title) Promise~Conversation~
        +getRecentHistory(client, convId, limit) Promise~ConversationContext~
        +saveUserMessage(client, input) Promise~Message~
        +saveAssistantMessageWithCitations(client, input) Promise~Message~
        +scrubDeletedDocumentCitations(client, docId) Promise~number~
        +updateCompactedSummary(client, convId, summary, upToMsgId) Promise~void~
    }

    BaseRepository <|-- UserRepository
    BaseRepository <|-- DocumentRepository
    BaseRepository <|-- DocumentVersionRepository
    BaseRepository <|-- ChunkRepository
    BaseRepository <|-- ChatRepository

    %% Services
    class AuthService {
        +signup(email, password) Promise~AuthResult~
        +login(email, password) Promise~AuthResult~
        +verifyJwt(token) TokenPayload
    }
    class DocumentService {
        +upload(userId, file, opts) Promise~UploadOutcomeDTO~
        +list(userId) Promise~DocumentWithActiveVersionDTO[]~
        +getVersionHistory(userId, docId) Promise~DocumentVersionDTO[]~
        +streamOriginalFile(userId, docId, verId) Promise~FileStreamDTO~
        +deletePermanently(userId, docId) Promise~DeleteSummaryDTO~
    }
    class IngestionPipelineService {
        -activeJobs: Map~string, AbortController~
        +enqueue(job: IngestionJob) void
        +abortByDocument(docId: string) void
        -runJob(job: IngestionJob, signal: AbortSignal) Promise~void~
    }
    class PromptSafetyService {
        +scanTextForInjection(text: string) SafetyScanResult
        +buildSandboxedPrompt(input: PromptBuildInput) LLMRequest
        +sanitizeStreamChunk(text: string) string
        +stripEgressVectors(markdown: string, allowedUrls: Set~string~) string
    }
    class CitationVerifierService {
        +extractAndVerify(rawAnswer: string, handleMap: Map~string, ParentChunkWithMeta~) VerifiedAnswer
        -resolveSpanOffsets(quote: string, verbatim: string) SpanMatch | null
    }
    class ChatContextCompactor {
        -inFlight: Set~string~
        +maybeSchedule(userId: string, convId: string, tokenCount: number) void
    }
    class RagOrchestratorService {
        +askStreaming(userId, convId, question, scopeDocIds, signal) AsyncIterable~ChatSseEvent~
        -rewriteQueryIfNeeded(question, history) Promise~string~
        -fuseRrf(dense, sparse, k) ChildCandidate[]
        -expandToParentBudget(rankedChildren, maxTokens) ParentChunkWithMeta[]
    }

    AuthService --> TenantTransactionManager
    AuthService --> UserRepository
    DocumentService --> TenantTransactionManager
    DocumentService --> DocumentRepository
    DocumentService --> DocumentVersionRepository
    DocumentService --> ChatRepository
    DocumentService --> IFileStorage
    DocumentService --> IngestionPipelineService
    IngestionPipelineService --> TenantTransactionManager
    IngestionPipelineService --> DocumentParserRegistry
    IngestionPipelineService --> HierarchicalTableChunker
    IngestionPipelineService --> IEmbeddingProvider
    IngestionPipelineService --> ChunkRepository
    IngestionPipelineService --> DocumentVersionRepository
    IngestionPipelineService --> PromptSafetyService
    RagOrchestratorService --> TenantTransactionManager
    RagOrchestratorService --> ChunkRepository
    RagOrchestratorService --> ChatRepository
    RagOrchestratorService --> IEmbeddingProvider
    RagOrchestratorService --> IRerankerProvider
    RagOrchestratorService --> ILLMProvider
    RagOrchestratorService --> PromptSafetyService
    RagOrchestratorService --> CitationVerifierService
    RagOrchestratorService --> ChatContextCompactor

```

### 3.2 Applied OOP & SOLID Patterns (Anti-Duplication Design)

* **Single Responsibility (SRP):** Express controllers only parse cookies/Zod inputs and pipe HTTP/SSE responses; `TenantTransactionManager` solely enforces RLS transaction scope; `HierarchicalTableChunker` solely constructs Parent-Child drafts; `PromptSafetyService` solely handles injection tagging, XML escaping, Spotlighting, and egress stripping; `CitationVerifierService` solely resolves handles and character spans.
* **Open/Closed (OCP):** `DocumentParserRegistry` uses the **Strategy Pattern**—adding `.xlsx` or OCR support means registering one new `IDocumentParser` class without touching `IngestionPipelineService`. Likewise, `OpenAICompatibleLLMClient` serves both **Groq** (`[https://api.groq.com/openai/v1](https://api.groq.com/openai/v1)`) and **local OmniRoute** (`http://localhost:20128/v1`) from one DRY implementation (strictly scoping Groq-only `reasoning_effort="low"` to `provider === "groq"` + `gpt-oss` models).


* **Liskov Substitution (LSP):** `CrossEncoderRerankerClient` (Cohere/Jina) and `LlmFallbackRerankerClient` (Groq JSON scorer) both return calibrated `[0.0, 1.0]` scores on the identical `IRerankerProvider` contract, so the abstention gate works identically even if a reviewer runs the repo without a separate reranker API key.
* **Interface Segregation (ISP):** Separate focused interfaces for `ILLMProvider`, `IEmbeddingProvider`, and `IRerankerProvider` prevent coupling chat streaming models (Groq) to embedding hosts (Gemini).
* **Dependency Inversion (DIP):** All dependencies are wired once inside `container.ts`, allowing the 7-scenario adversarial test harness to swap only the DB connection string and optionally inject deterministic stubs while running 100% real services.

---

## 4. Step-by-Step Execution Flow (Stages 0 to 7)

### Stage 0: System Boot, Pre-Warming & Integrity Verification

* **Trigger & Input:** `docker compose up` (or local startup scripts) reads `.env` validated through `backend/src/config/env.ts` (Zod).
* **Processing Steps:**
1. `postgres:17` (`pgvector/pgvector:pg17`) starts and executes idempotent SQL migrations as `db_migrator` (creating extensions, `app_user` role, tables, indexes, and `FORCE RLS` policies).
2. `parser-sidecar` (FastAPI + `PyMuPDF4LLM` + `pdfplumber` on `:8001`) boots and exposes `GET /health`.
3. Express backend (`:4000`) boots:
* Validates all required `.env` variables via Zod (`JWT_SECRET`, `DATABASE_URL`, `GROQ_API_KEY`, `GEMINI_API_KEY`, per-role providers).
* Verifies `pgvector >= 0.8.0` via `SELECT extversion FROM pg_extension WHERE extname = 'vector'`.
* **RLS Self-Check:** Verifies the runtime DB role (`current_user === 'app_user'`) has `rolbypassrls = false` and `relforcerowsecurity = true` on all 7 tenant tables.
* **Orphaned Job Recovery:** Marks any `document_versions` left in `'parsing' | 'chunking' | 'embedding'` from a prior server crash as `'failed'` (`error_message = 'Interrupted by server restart; please re-upload'`) so documents never hang forever in "Processing...".
* Wires the DI `container.ts` and starts listening on `:4000`.


4. Next.js frontend (`:3000`) boots and points `NEXT_PUBLIC_API_URL` to `:4000`.


* **Conditions & Branches:**
* *If `pgvector < 0.8.0` or `rolbypassrls = true` on `app_user`:* **Fail fast** (`process.exit(1)`) with a fatal boot error—never start an insecure or recall-broken server.
* *If `parser-sidecar` is still warming up:* Retry `/health` with exponential backoff (5 attempts × 1s) before failing boot.
* *If `RERANKER_API_KEY` is omitted:* Log warning and automatically bind `LlmFallbackRerankerClient` (Groq).


* **Output & Side Effects:** Healthy services responding on `/api/v1/health`; zero dangling ingestion states.

---

### Stage 1: Authentication & Multi-Tenant Request Gate

* **Trigger & Input:** `POST /api/v1/auth/signup`, `POST /api/v1/auth/login`, or any authenticated `/api/v1/*` request carrying the `vl_session` `HttpOnly` cookie.
* **Processing Steps:**
1. **Signup / Login:** Validate email & password (min 8 chars) via Zod. Hash passwords with `argon2id` (memory-hard). On valid credentials, sign a short-lived HS256 JWT (`{ sub: userId, email }`, 24h TTL) and set cookie `vl_session` (`HttpOnly`, `SameSite=Lax`, `Secure` in prod, `Path=/`).
2. **Protected Route Guard (`authGuard`):** Read `req.cookies.vl_session`, verify JWT signature and expiry, attach `req.userId = payload.sub`. **Never accept `userId` from request body, query params, or headers.**
3. **Tenant Transaction Entry:** Inside the Service method, `TenantTransactionManager.runAsTenant(req.userId, async (client) => ...)` opens a `BEGIN` block and executes `SELECT set_config('app.current_user_id', $1, true)` before any repository SQL runs.


* **Conditions & Branches:**
* *Duplicate email on signup:* Return `409 EMAIL_ALREADY_EXISTS`.
* *Invalid password or unknown email on login:* Return uniform `401 INVALID_CREDENTIALS` (prevents account enumeration).
* *Missing/expired/tampered cookie:* Return `401 UNAUTHORIZED`.
* *User B guesses User A's `documentId` or `conversationId`:* PostgreSQL RLS returns 0 rows → Service throws `NotFoundError` (`404 NOT_FOUND`) so the API never leaks whether User A's resource ID exists.


* **Output & Side Effects:** Authenticated session cookie; strictly tenant-isolated PostgreSQL transaction context.

---

### Stage 2: Document Upload, Conflict Resolution & Isolated Storage

* **Trigger & Input:** `POST /api/v1/documents/upload` (`multipart/form-data`: `file`, optional `target_document_id`, optional `conflict_mode: "new_version" | "separate_document"`).
* **Processing Steps:**
1. `UploadMagicByteGuard` streams upload to a temp buffer/file capped at `25 MB`, inspects **real file magic bytes** (`%PDF-` for PDF, ZIP/OOXML header for `.docx`, UTF-8 validity for `.txt`/`.md`), rejects spoofed extensions, and computes `sha256_hash`.
2. `DocumentService.upload` enters `runAsTenant(userId)`:
* Resolves `normalized_filename = filename.trim().toLowerCase()`.
* If `target_document_id` is passed (user clicked **"Upload New Version"**): verifies document ownership under RLS and computes `nextVersion = max(version_number) + 1`.
* Else checks `DocumentRepository.findByNormalizedFilename(client, normalized_filename)`.


3. Writes binary to `storage/{userId}/{documentId}/{versionId}/{sha256_prefix}.bin` via `LocalDiskStorage.save`.
4. Inserts `document_versions` row (`status = 'queued'`, `is_active = FALSE`).
5. Enqueues `{ userId, documentId, versionId, storageKey, mimeType, title, versionNumber }` into `IngestionPipelineService.enqueue(job)` and returns immediately.


* **Conditions & Branches:**
* *Spoofed extension or unsupported MIME / >25 MB:* Return `415 UNSUPPORTED_FILE_TYPE` or `413 FILE_TOO_LARGE` before touching DB or storage.
* *Same filename already exists & `conflict_mode` not set:* Return `409 VERSION_CONFLICT` with `existing_document_id` and `current_active_version` so the UI opens the **"Upload as v2 or Keep Separate?"** modal.
* *Identical `sha256_hash` already active on `target_document_id`:* Return `200 OK` with `deduplicated: true` (saves embedding cost, no duplicate version created).
* *Disk write fails after DB insert:* Roll back PostgreSQL transaction cleanly so no broken version row survives.


* **Output & Side Effects:** HTTP `202 Accepted` with `{ document_id, version_id, version_number, status: "queued" }`; existing `v1` remains `is_active = TRUE` with zero downtime while `v2` processes.

---

### Stage 3: Async Table-Aware Ingestion, Dual Chunking & Atomic Version Swap

```mermaid
flowchart TD
    Q["Job Dequeued (AbortController Registered)"] --> P["Stage 3a: Status='parsing'<br/>Route via DocumentParserRegistry<br/>(PDF → Python Sidecar PyMuPDF4LLM + pdfplumber)"]
    P --> SC{"Empty text OR<br/>is_scanned_suspect=true?"}
    SC -->|Yes| FAIL_SC["Status='failed': 'Scanned/image-only PDF detected'<br/>(Existing v1 stays active & untouched!)"]
    SC -->|No| CH["Stage 3b: Status='chunking'<br/>HierarchicalTableChunker:<br/>• Parents: ~900-tok sections + intact/header-repeating GFM tables<br/>• Children: ~250-tok prose windows + Table Summaries + Row Slices<br/>• Contextual Header: [Doc | vN | Section | Page]"]
    CH --> SAFE["Stage 3c: PromptSafetyService + Doc Overview<br/>• Non-destructive injection heuristic tagging<br/>• Generate 3-5 bullet 'What's Inside' overview (Gemini)"]
    SAFE --> EMB["Stage 3d: Status='embedding'<br/>Batch embed all child search_text (768-dim)<br/>with concurrency limit & retry backoff"]
    EMB --> ABORT{"signal.aborted?<br/>(User deleted doc mid-job?)"}
    ABORT -->|Yes| DROP["Discard in-memory artifacts immediately<br/>(Zero orphan chunks written!)"]
    ABORT -->|No| TX["Stage 3e: Single ACID PostgreSQL Transaction (RLS)<br/>1. INSERT parent_chunks + child_chunks (is_active=FALSE)<br/>2. UPDATE prev active version & child_chunks → is_active=FALSE, status='superseded'<br/>3. UPDATE new version & child_chunks → is_active=TRUE, status='ready'"]
    TX --> DONE["Push SSE / Poll Update: Document Ready (vN Active)"]

```

* **Trigger & Input:** In-process worker pulls `IngestionJob` (bounded concurrency = 2 jobs at a time to protect laptop RAM and API rate limits) and registers an `AbortController` keyed by `documentId`.
* **Processing Steps:**
1. **Parsing (`status = 'parsing'`):**
* PDFs are streamed to `POST http://parser-sidecar:8001/parse`. The sidecar uses `PyMuPDF4LLM` + `pdfplumber` to emit structured JSON pages containing ordered blocks (`heading`, `paragraph`, `list`, `table` as lossless GFM Markdown), `page_number`, `section_path`, exact `[char_start, char_end)` offsets, and `is_scanned_suspect`.
* `.docx`, `.md`, and `.txt` run natively in Node via `DocxParser` (`mammoth`) and `PlainTextParser`.


2. **Hierarchical & Dual Table Chunking (`status = 'chunking'`):**
* **Prose Blocks:** Grouped under active `section_path` into `parent_chunks` (~700–1,000 tokens); sliced into overlapping `child_chunks` (`prose_window`, ~220–280 tokens, ~15% overlap).
* **Table Blocks (Dual Representation):** Each Markdown table becomes a `parent_chunk` (`chunk_type = 'table'`). If a table exceeds 1,200 tokens, it is split strictly between rows with **both table caption and Markdown header row (`| Col A | Col B |`) repeated at the top of every split parent**. For each table parent, we generate:
1. One `table_summary` child (2–3 natural-language sentences via background `gemini-3.5-flash-lite` describing columns, units, and row entities).
2. Linearized `table_rows` children (`"Row: Tier 2 Enterprise | Monthly Uptime: 99.5% | Q3 Penalty Credit: 10%"`) grouped ~5 rows per child.


* Every child's `search_text` is prefixed with `[Doc: {title} (v{N}) | Section: {section_path} | Page: {page_start}]` (Contextual Retrieval header), while `parent_chunks.verbatim_text` stays 100% raw for exact quote matching.


3. **Safety Tagging & Document Overview:**
* `PromptSafetyService.scanTextForInjection(parent.verbatim_text)` flags instruction-override patterns, hidden zero-width Unicode characters, and suspicious hidden-text alerts from the parser **without dropping chunks** (avoiding false-positive recall loss on legitimate security policies).
* Background `gemini-3.5-flash-lite` generates `overview_json` (3–5 summary bullets, key topics, and any flagged page warnings) to power the **"What's Inside"** drawer.


4. **Batch Embedding (`status = 'embedding'`):** Embeds child `search_text` in batches of 64 via `IEmbeddingProvider` (`gemini-embedding-001`, 768 dims) with exponential backoff on HTTP 429/503.
5. **Atomic Zero-Downtime Activation (1 ACID Transaction):** Checks `signal.aborted`; inside `runAsTenant(userId)`:
* Bulk inserts `parent_chunks` and `child_chunks`.
* Sets previous active `document_versions` row (`status = 'superseded', is_active = FALSE`) and all its `child_chunks` (`is_active = FALSE`).
* Sets new `document_versions` row (`status = 'ready', is_active = TRUE, activated_at = NOW()`) and all its `child_chunks` (`is_active = TRUE`).




* **Conditions & Branches:**
* *Scanned/image-only PDF (`total_chars < 50` across pages with images):* Marks version `failed` with explicit message (*"This PDF appears to be scanned images without embedded text. OCR is not enabled in v1."*). Existing `v1` stays `is_active = TRUE`.
* *Parser sidecar timeout (>60s) or corrupt PDF:* Marks version `failed`; `v1` stays untouched.
* *User deletes the document mid-ingestion:* `AbortController` aborts HTTP calls and aborts right before Step 5's SQL commit; even if Step 5 already started, PostgreSQL `documents` lock / FK cascade prevents orphan writes.
* *Background summary LLM fails/rate-limits:* Fall back gracefully to deterministic header+first-row summary (`"Table under {section_path} with columns: ..."`) so ingestion never fails over a summary helper.


* **Output & Side Effects:** Version transitions cleanly to `ready` (`is_active = TRUE`); `v1` is immediately invisible to all future queries; UI receives status update via `GET /api/v1/documents/:id/status` or SSE.

---

### Stage 4: Cascading Hard Delete (Zero-Residue Purge)

* **Trigger & Input:** `DELETE /api/v1/documents/:documentId` (authenticated as `req.userId`).
* **Processing Steps:**
1. `IngestionPipelineService.abortByDocument(documentId)` immediately cancels any in-flight parsing/embedding job for that document.
2. Inside `TenantTransactionManager.runAsTenant(userId)`:
* Calls `ChatRepository.scrubDeletedDocumentCitations(client, documentId)` → sets `document_id = NULL, version_id = NULL, parent_chunk_id = NULL, quoted_span = NULL, excerpt_snapshot = NULL, is_source_deleted = TRUE` across all historical `message_citations`.
* Calls `DocumentRepository.hardDelete(client, documentId)` → `DELETE FROM documents WHERE id = $1` triggers PostgreSQL `ON DELETE CASCADE` across `document_versions` → `parent_chunks` → `child_chunks` (atomically purging all metadata, 768-dim vectors, HNSW entries, GIN `tsvector` rows, and document overviews).


3. After DB commit succeeds, `LocalDiskStorage.deletePrefix("{userId}/{documentId}/")` recursively deletes every binary version file from disk.


* **Conditions & Branches:**
* *Document does not exist or belongs to another user:* RLS hides it → `hardDelete` returns `false` → `404 NOT_FOUND`.
* *Disk unlink hits transient OS error:* Log structured cleanup alert (`orphan_file_cleanup_needed`) while keeping DB delete committed (since deleted data is already unreachable via API and RAG); retry unlink once asynchronously.


* **Output & Side Effects:** HTTP `200 OK` `{ deleted: true, citations_scrubbed: N, files_removed: M }`; zero searchable bytes remain anywhere.

---

### Stage 5: Real-Time Hybrid RAG Chat, Reranking, Injection Defense & Verified Citations

```mermaid
sequenceDiagram
    participant UI as Next.js Chat UI
    participant API as Express ChatController
    participant RAG as RagOrchestratorService
    participant PG as PostgreSQL 17 (RLS + pgvector 0.8+)
    participant RR as Reranker Provider
    participant GROQ as Groq (openai/gpt-oss-20b)
    participant VER as CitationVerifierService
    participant COMP as ChatContextCompactor (Gemini)

    UI->>API: POST /api/v1/chats/:id/messages (SSE, HttpOnly JWT)
    API->>RAG: askStreaming(req.userId, convId, question, scopeDocIds, abortSignal)

    RAG->>PG: Tx 1 (RLS): Verify conv ownership, save user message, load summary + last 4 turns
    alt Multi-turn follow-up (history > 0)
        RAG->>GROQ: Step 5a: Rewrite follow-up into standalone search query
    end

    RAG->>RAG: Step 5b: Embed standalone query (gemini-embedding-001, 768d)

    Note over RAG,PG: Step 5c: Tenant-Locked Hybrid Search (1 RLS Transaction)
    RAG->>PG: SET LOCAL app.current_user_id = $userId<br/>SET LOCAL hnsw.iterative_scan = relaxed_order
    par Dense + Sparse on child_chunks (WHERE is_active = TRUE)
        RAG->>PG: Dense Vector Top-25 (embedding <=> $vec)
        RAG->>PG: Sparse FTS Top-25 (fts_vector @@ websearch_to_tsquery)
    end
    PG-->>RAG: Ranked Dense + Sparse child lists

    RAG->>RAG: Step 5d: Reciprocal Rank Fusion (k=60) → Top 20 distinct children
    RAG->>RR: Step 5e: Cross-Encoder Rerank Top 20 children
    RR-->>RAG: Calibrated scores [0.0..1.0]

    alt 0 active hits OR top_score < 0.18 (Pre-Generation Abstention Gate)
        RAG->>PG: Save assistant refusal (is_abstention=true)
        RAG-->>UI: SSE event: abstention + done (0 LLM hallucination risk)
    else Confident Evidence Found
        RAG->>PG: Step 5f: Permission-Safe Parent Expansion (Same RLS Scope)<br/>Group by parent_chunk_id (max child score), top 6 parents <= 4,500 tok
        RAG->>RAG: Step 5g: PromptSafetyService builds 3-Block Sandboxed Prompt<br/>• Block 1: Static Rules (prefix-cached)<br/>• Block 2: Compacted Summary + Recent 4 turns<br/>• Block 3: <untrusted_source handle="S1"..> (Spotlighting if flagged)
        RAG->>GROQ: Stream completion (reasoning_effort="low", temp=0.1)
        loop Streaming Answer Tokens
            GROQ-->>RAG: Token delta (message.content only, hold back <citations_json> tail)
            RAG-->>UI: SSE event: token (egress-sanitized)
        end
        RAG->>VER: Step 5h: Validate handles S1..Sk + resolve verbatim quotes → [start, end)
        alt Zero verified citations on factual answer
            RAG->>PG: Save safe abstention override
            RAG-->>UI: SSE event: replace_with_abstention + done
        else Verified Citations
            RAG->>PG: Persist assistant message + verified message_citations + telemetry
            RAG-->>UI: SSE event: verified_citations + done
        end
        opt History > 3,500 tokens & not already compacting
            RAG--)COMP: Fire-and-forget async background compaction (0ms live delay)
        end
    end

```

* **Trigger & Input:** `POST /api/v1/chats/:conversationId/messages` with `{ content: string, document_ids?: string[] }`. Express configures `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`, and wires `req.on('close', () => abortController.abort())`.
* **Processing Steps:**
1. **Persist User Turn & Load Context:** Inside RLS transaction, verifies `conversationId` belongs to `userId`, inserts user message, and loads `compacted_summary` + last 4 messages.
2. **Standalone Query Rewrite:** Skipped on Turn 1 (0ms). On follow-up turns, calls Groq (`openai/gpt-oss-20b`, `reasoning_effort="low"`) to resolve pronouns (*"What about Tier 3?"* → *"What is the Q3 SLA penalty credit for Tier 3 in Acme MSA?"*).
3. **Hybrid Retrieval (`ChunkRepository.hybridSearch`):**
* Runs inside `runAsTenant(userId)` with `SET LOCAL hnsw.iterative_scan = relaxed_order`.
* **Branch A (Dense):** Top 25 `child_chunks` ordered by `embedding <=> $1` where `is_active = TRUE` (and optional `document_id = ANY($3)`).
* **Branch B (Sparse):** Top 25 `child_chunks` where `is_active = TRUE AND fts_vector @@ websearch_to_tsquery('english', $2)` ordered by `ts_rank_cd(fts_vector, query)`.


4. **Reciprocal Rank Fusion (RRF):** Scores every unique `child_id` via $\text{RRF}(d) = \frac{1}{60 + r_{\text{dense}}(d)} + \frac{1}{60 + r_{\text{sparse}}(d)}$ and selects the Top 20 children.
5. **Reranking + Pre-Generation Abstention Gate:** Passes Top 20 children to `IRerankerProvider`. If **0 chunks exist** OR `max_score < ABSTENTION_THRESHOLD` (`0.18`), **short-circuits before calling Groq**, persists an honest abstention message, and emits SSE `abstention` + `done`.
6. **Permission-Safe Parent Expansion:** Groups ranked children by `parent_chunk_id` (scoring each parent by its max child rerank score), fetches full `parent_chunks` + document/version metadata inside the RLS transaction, deduplicates, and packs up to 6 parents within a strict **4,500-token context budget**.
7. **Prompt Sandboxing & Spotlighting (`PromptSafetyService`):**
* **Block 1 (100% Static Prefix, >1,024 tokens):** Fixed system rules, citation format, refusal rules, and injection-resistance hierarchy (hits Groq/Gemini prefix cache across all requests).


* **Block 2 (Conversation History):** Optional `compacted_summary` + last 4 verbatim turns.
* **Block 3 (Current Turn Sources + Question):** Escapes any `</untrusted_source>` inside chunk text; wraps each parent in `<untrusted_source handle="S1" doc="..." version="v2" page="14" section="...">`. For any chunk with `injection_risk_flag = TRUE`, applies **Spotlighting whitespace datamarking** (`^` between tokens) and marks `spotlighting="active"` so injected imperatives lose instruction salience.


8. **Groq Streaming + Tail Buffering:** Streams `choice.message.content` deltas from `openai/gpt-oss-20b`. A small stream state machine forwards visible prose tokens immediately while holding back once `<citations_json>` starts so raw JSON never flashes in the UI. Every chunk passes through `PromptSafetyService.sanitizeStreamChunk` to block external `![img](...)` exfiltration syntax.
9. **Deterministic Citation & Span Verification (`CitationVerifierService`):**
* Parses `<citations_json>` mapping each cited `S1..Sk` to a verbatim supporting quote (≤25 words).
* Drops any handle not in `handle_to_parent_map` (eliminates hallucinated `[S99]`).
* Resolves each `quoted_span` inside `parent.verbatim_text` via 3-tier match: (a) exact substring → (b) whitespace/case-normalized match → (c) bounded trigram/fuzzy match (≥0.80 similarity) to compute exact `[highlight_start, highlight_end)` indices.
* Remaps surviving handles sequentially to `[1]`, `[2]`, ... in the final saved prose and emits SSE `verified_citations` + `done`.




* **Conditions & Branches:**
* *User has 0 uploaded/ready documents:* Short-circuits immediately with friendly prompt: *"Upload a document first to start asking questions."*
* *Scoped `document_ids` includes a still-processing or deleted doc:* Ignored/validated safely; if zero ready docs remain in scope, returns clear guidance.
* *Reranker API times out (>3s) or returns 5xx:* Falls back automatically to RRF rank ordering + calibrated cosine floor (`0.38`) and logs `reranker_fallback: true` in `retrieval_telemetry_json`.
* *LLM emits zero valid citations despite making factual claims (and did not self-abstain):* Post-generation gate replaces response with safe abstention (`replace_with_abstention` SSE event) rather than serving an unsupported claim.
* *Malformed `<citations_json>` tail:* Falls back to regex extraction of valid `[Sn]` handles present in the prose and links them to their verified parent excerpts (with `highlight_start = null` instead of crashing the stream).
* *Client closes browser tab mid-stream:* `req.on('close')` fires `abortController.abort()`, immediately canceling the Groq HTTP stream to stop token spend.
* *Groq returns 429/503:* Retry once with 500ms jitter, then optionally fail over to configured fallback provider (`gemini` or `openai` OmniRoute) or emit clean SSE `error` event.


* **Output & Side Effects:** Persisted `messages` + `message_citations` rows; live highlighted citations in Next.js; optional fire-and-forget background `ChatContextCompactor` task.

---

### Stage 6: Asynchronous Background History Compaction (Long Multi-Turn Chats)

* **Trigger & Input:** Fired non-blockingly after Stage 5 finishes if uncompacted conversation messages exceed **3,500 tokens** (and `conversationId` is not already in `inFlight`).
* **Processing Steps:**
1. Snapshots all uncompacted messages **except the last 4 messages (Hot Tail)**, recording `snapshotEndMessageId`.
2. Calls background `gemini-3.5-flash-lite` (separate quota bucket from Groq chat) to merge `previousCompactedSummary + snapshotSlice` into a lossless ≤250-token structured summary of prior questions, document findings, and active topics.
3. Updates `conversations.compacted_summary` and `conversations.compacted_up_to_message_id = snapshotEndMessageId` inside `runAsTenant(userId)`.


* **Conditions & Branches:**
* *User sends another message while compaction is running:* New messages sit strictly after `snapshotEndMessageId` and are never overwritten.
* *User deletes the conversation while compaction is running:* `UPDATE` affects 0 rows under RLS; silently discarded.
* *Background Gemini call fails:* Logs warning and leaves previous summary intact; next turn retries naturally with zero user impact.


* **Output & Side Effects:** O(1) bounded prompt size on 30+ turn document research sessions with **0ms added latency** to live chat and 100% preservation of Block 1 prefix caching.



---

### Stage 7: Authenticated Source Inspection & PDF Page Deep-Linking

* **Trigger & Input:** User clicks inline badge **`[1] Acme_MSA.pdf · v2 · p. 14`** or clicks **"Open PDF at Page 14"**.
* **Processing Steps:**
1. **Evidence Drawer (Instant, 0 Network Calls):** Next.js opens the right-hand drawer using the `VerifiedCitation` payload already attached to the message, rendering `excerpt_snapshot` (with full GFM Markdown tables via safe `react-markdown`) and highlighting `[highlight_start, highlight_end)`.
2. **PDF Page Deep-Link:** Clicking **"Jump to Page 14"** requests `GET /api/v1/documents/:docId/versions/:verId/file#page=14`. Express validates `vl_session` cookie, verifies ownership of `(docId, verId)` under PostgreSQL RLS, sets `Content-Type: application/pdf`, `Content-Disposition: inline`, and `X-Content-Type-Options: nosniff`, and streams the binary from `LocalDiskStorage`.


* **Conditions & Branches:**
* *Document was deleted after the chat happened:* Citation badge displays muted `[Source permanently deleted]`; drawer shows deletion notice and disables PDF jump button.
* *User B pastes User A's PDF deep link:* Express RLS lookup returns `null` → HTTP `404 NOT_FOUND` (zero file leakage).


* **Output & Side Effects:** Side-by-side human verification in <2 seconds without ever exposing a public static file directory.

---

## 5. Complete API, Function & Event Registry

### 5.1 REST & SSE Endpoint Catalog (Express on `:4000`)

| Method | Path | Purpose | Success | Key Error Codes |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/health` | Liveness + PostgreSQL, `pgvector >= 0.8`, RLS role & Parser Sidecar health check | `200 OK` | `503` |
| `POST` | `/api/v1/auth/signup` | Create user (`argon2id`), set `HttpOnly` JWT cookie | `201 Created` | `400`, `409` |
| `POST` | `/api/v1/auth/login` | Verify credentials, set `HttpOnly` JWT cookie | `200 OK` | `400`, `401` |
| `POST` | `/api/v1/auth/logout` | Clear `vl_session` cookie | `200 OK` | — |
| `GET` | `/api/v1/auth/me` | Return current authenticated user profile | `200 OK` | `401` |
| `GET` | `/api/v1/documents` | List user's logical documents with active version, status & overview | `200 OK` | `401` |
| `POST` | `/api/v1/documents/upload` | Upload new doc or new version (`multipart/form-data`), enqueue async ingestion | `202 Accepted` | `400`, `401`, `409` (`VERSION_CONFLICT`), `413`, `415` |
| `GET` | `/api/v1/documents/:docId/versions` | List version history (`v1` superseded, `v2` active) + processing statuses | `200 OK` | `401`, `404` |
| `GET` | `/api/v1/documents/:docId/versions/:verId/file` | Authenticated inline PDF/file stream (supports `#page=N` viewer jump) | `200 OK` | `401`, `404` |
| `DELETE` | `/api/v1/documents/:docId` | Abort jobs + ACID cascading hard delete + scrub citations + unlink files | `200 OK` | `401`, `404` |
| `GET` | `/api/v1/chats` | List user's chat conversations ordered by `updated_at DESC` | `200 OK` | `401` |
| `POST` | `/api/v1/chats` | Create a new chat conversation | `201 Created` | `401` |
| `GET` | `/api/v1/chats/:convId/messages` | Fetch full message history + verified citations for a conversation | `200 OK` | `401`, `404` |
| `POST` | `/api/v1/chats/:convId/messages` | Run Hybrid RAG & stream answer + verified citations over **SSE** | `200 OK (SSE)` | `400`, `401`, `404`, `502` |
| `DELETE` | `/api/v1/chats/:convId` | Hard-delete a conversation and all its messages/citations | `200 OK` | `401`, `404` |

#### SSE Event Stream Protocol (`POST /api/v1/chats/:convId/messages`)

| SSE `event` Name | Payload Shape | When Emitted |
| --- | --- | --- |
| `status` | `{ "stage": "searching" | "reranking" | "generating" }` | Real-time progress pills in chat UI |
| `token` | `{ "delta": "Tier 2 Enterprise receives a 10%..." }` | Streamed visible prose tokens (egress-sanitized) |
| `abstention` | `{ "message_id": "...", "content": "I couldn't find reliable evidence..." }` | Pre-generation abstention gate triggered |
| `replace_with_abstention` | `{ "message_id": "...", "content": "I could not verify..." }` | Post-generation citation verification failed |
| `verified_citations` | `{ "message_id": "...", "final_content": "...", "citations": [...] }` | Verified handles remapped to `[1]..[k]` with exact highlight offsets |
| `done` | `{ "message_id": "...", "telemetry": { "total_ms": 940, "top_score": 0.91 } }` | Clean stream close |
| `error` | `{ "code": "LLM_UNAVAILABLE", "message": "..." }` | Recoverable runtime error |

#### Exact Sample Request / Response JSONs (Critical Endpoints)

**1. `POST /api/v1/documents/upload` (Version Conflict → `409 Conflict`, then retry with `conflict_mode=new_version` → `202 Accepted`)**

```json
// Response (202 Accepted after conflict_mode="new_version")
{
  "document_id": "doc_8a1f4c10-2e3b-4c7a-9b11-1f8e2c90a111",
  "version_id": "ver_2b9c7e22-91ab-4d0e-8c12-4a7d91c0b222",
  "title": "Acme_MSA.pdf",
  "version_number": 2,
  "status": "queued",
  "deduplicated": false
}

```

**2. `POST /api/v1/chats/:convId/messages` (Request Body)**

```json
{
  "content": "What is the Q3 SLA penalty credit and escalation window for Tier 2 Enterprise?",
  "document_ids": ["doc_8a1f4c10-2e3b-4c7a-9b11-1f8e2c90a111"]
}

```

**3. `DELETE /api/v1/documents/:docId` (Response `200 OK`)**

```json
{
  "deleted": true,
  "document_id": "doc_8a1f4c10-2e3b-4c7a-9b11-1f8e2c90a111",
  "versions_purged": 2,
  "citations_scrubbed": 5,
  "files_removed": 2
}

```

### 5.2 Complete Function & Module Registry

| Module / File | Class / Function | Inputs | State Mutations / Side Effects | Return Value |
| --- | --- | --- | --- | --- |
| `backend/src/db/tenantTx.ts` | `TenantTransactionManager.runAsTenant` | `userId, callback` | Acquires `app_user` client, `BEGIN`, `set_config('app.current_user_id', userId, true)`, `COMMIT`/`ROLLBACK` | `Promise<T>` |
| `backend/src/api/middleware/authGuard.ts` | `authGuard` | `req, res, next` | Verifies `vl_session` cookie; attaches `req.userId` | Calls `next()` or `401` |
| `backend/src/api/middleware/uploadGuard.ts` | `validateUploadedFile` | `MulterFile` | Checks size ≤25MB, verifies magic bytes (`%PDF-`, OOXML, UTF-8), computes SHA-256 | `ValidatedUpload` |
| `backend/src/services/authService.ts` | `AuthService.signup` / `login` | `email, password` | Inserts `users` row (`argon2id`) on signup; mints HS256 JWT | `AuthSessionDTO` |
| `backend/src/services/documentService.ts` | `DocumentService.upload` | `userId, file, opts` | Checks filename conflict, writes isolated binary, inserts `queued` version, enqueues ingestion job | `UploadOutcomeDTO` |
| `backend/src/services/documentService.ts` | `DocumentService.deletePermanently` | `userId, docId` | Aborts in-flight job, scrubs `message_citations`, cascades `DELETE FROM documents`, deletes disk folder | `DeleteSummaryDTO` |
| `backend/src/services/ingestionPipelineService.ts` | `IngestionPipelineService.runJob` | `job, abortSignal` | Updates version stages (`parsing`→`chunking`→`embedding`), runs atomic `v1→v2` activation tx | `Promise<void>` |
| `backend/src/gateways/parsers/sidecarPdfParser.ts` | `SidecarPdfParser.parse` | `filePath, name` | Calls `POST parser-sidecar:8001/parse` with 60s timeout | `ParsedDocument` |
| `backend/src/gateways/chunker/hierarchicalTableChunker.ts` | `HierarchicalTableChunker.buildHierarchy` | `docMeta, parsedDoc, signal` | Calls background `gemini-3.5-flash-lite` for table summaries + doc overview | `{ parents, children, overview }` |
| `backend/src/repositories/chunkRepository.ts` | `ChunkRepository.hybridSearch` | `client, vec, queryText, scopeDocIds` | Sets `hnsw.iterative_scan = relaxed_order`; runs dense + `websearch_to_tsquery` FTS under RLS | `{ denseHits, sparseHits }` |
| `backend/src/services/promptSafetyService.ts` | `PromptSafetyService.buildSandboxedPrompt` | `history, parents, question` | Escapes `</untrusted_source>`, applies Spotlighting `^` datamarking to flagged chunks | `LLMRequest` (3-Block) |
| `backend/src/services/citationVerifierService.ts` | `CitationVerifierService.extractAndVerify` | `rawAnswer, handleMap` | Strips `<citations_json>`, drops fake handles, computes `[highlight_start, highlight_end)`, strips egress URLs | `VerifiedAnswer` |
| `backend/src/services/ragOrchestratorService.ts` | `RagOrchestratorService.askStreaming` | `userId, convId, question, scopeDocIds, signal` | Saves user msg, runs hybrid RAG + rerank + abstention gate + Groq stream, saves verified msg, triggers async compactor | `AsyncIterable<ChatSseEvent>` |
| `backend/src/services/chatContextCompactor.ts` | `ChatContextCompactor.maybeSchedule` | `userId, convId, tokens` | Spawns background Gemini summarization on messages before Hot Tail; updates `conversations.compacted_summary` | `void` (non-blocking) |
| `parser-sidecar/app/main.py` | `parse_pdf` | Uploaded PDF stream | Extracts per-page headings, paragraphs, GFM tables (`PyMuPDF4LLM` + `pdfplumber`), offsets & scanned flag | `ParsedDocumentJSON` |
| `frontend/src/lib/api.ts` | `streamChatMessage` | `convId, body, handlers, signal` | Consumes Express SSE stream with `fetch` + `ReadableStream` decoder | `Promise<void>` |
| `frontend/src/components/ChatPanel.tsx` | `ChatPanel` | `conversationId, scopedDocIds` | Renders safe Markdown (zero raw HTML / blocked external `<img>`), clickable `[1]` citation pills | JSX |
| `frontend/src/components/EvidenceDrawer.tsx` | `EvidenceDrawer` | `citation, onClose` | Renders full parent excerpt/table with highlighted `[start, end)` span + authenticated PDF `#page=N` link | JSX |

---

## 6. Performance, Latency & Guardrails Matrix

### 6.1 End-to-End Chat Latency Budget (Time-to-First-Token)

$$\text{TTFT}_{\text{total}} = T_{\text{rewrite (opt)}} + T_{\text{embed}} + T_{\text{hybrid SQL}} + T_{\text{rerank}} + T_{\text{Groq TTFT}}$$

| Stage | Target Budget | Exact Engineering Optimizations Applied |
| --- | --- | --- |
| **1. Query Rewrite** | `0 ms` (Turn 1) / `~140 ms` (Follow-up) | Completely skipped on Turn 1; uses Groq `openai/gpt-oss-20b` (`reasoning_effort="low"`, max 60 tokens) on multi-turn follow-ups. |
| **2. Query Embedding** | `~90–140 ms` | Single 768-dim `gemini-embedding-001` call with persistent HTTP keep-alive pool. |
| **3. Tenant Hybrid SQL** | `~20–45 ms` | Zero-join denormalized `is_active` on `child_chunks`, HNSW (`m=16`) + `hnsw.iterative_scan = relaxed_order`, GIN `tsvector`, dense & sparse run concurrently. |
| **4. Cross-Encoder Rerank** | `~120–200 ms` | Caps candidate pool to Top 20 RRF children; short-circuits immediately on abstention (saves entire LLM turn). |
| **5. Groq LLM TTFT** | `~220–350 ms` | Ultra-fast Groq inference (`openai/gpt-oss-20b`, `reasoning_effort="low"`), **Block 1 static prefix (>1,024 tokens)** for KV prefix caching, hard 4,500-token context cap. |
| **6. Verification & Compaction** | `~5 ms` (verify) / `0 ms` (compaction) | Span verification runs locally in TypeScript (<5ms); `ChatContextCompactor` runs asynchronously after the stream finishes (`0ms` live delay).

 |
| **Total Perceived TTFT** | **`~460–880 ms`** | Streams tokens live via SSE; abstentions resolve in **`<450 ms`** without invoking Groq. |

### 6.2 Guardrails, Security & Reliability Matrix

| ViralLens Requirement / Risk | Primary Enforcement Layer | How It Is Guaranteed |
| --- | --- | --- |
| **1. Strict Multi-Tenant Privacy** (*"Nobody else should ever see my docs"*) | **Database + Auth (Architectural)** | `HttpOnly` JWT cookie → `TenantTransactionManager` sets `SET LOCAL app.current_user_id` → PostgreSQL **`FORCE ROW LEVEL SECURITY`** under restricted `app_user` (`NOBYPASSRLS`) on all 7 tables + RLS-verified binary streaming. |
| **2. Groundedness & No Hallucinations** (*"Wrong answer is worse than no answer"*) | **Code Gate (Pre & Post LLM)** | Pre-LLM deterministic abstention gate (`0` hits or rerank score `< 0.18`) + Post-LLM `CitationVerifierService` verifying handles `S1..Sk` and verbatim quote spans before returning. |
| **3. Verifiable Provenance** (*"Need to see where each answer came from"*) | **Index + Code Verifier + UI** | Stable `(doc, vN, page, section_path, char_start..end)` coordinates + quote-to-span `[highlight_start, highlight_end)` highlighting + authenticated PDF `#page=N` viewer link. |
| **4. Fresh Versions Only** (*"Can't have answers from the old one"*) | **Database Constraint + ACID Tx** | Partial unique index `uq_one_active_version_per_doc` + single ACID transaction flipping `v1` (`superseded`, `is_active=FALSE`) and `v2` (`ready`, `is_active=TRUE`) across both `document_versions` and `child_chunks`. |
| **5. Long PDFs Full of Tables** (*"Tables, not neat text"*) | **Parser Sidecar + Dual Chunker + Hybrid Search** | `PyMuPDF4LLM` + `pdfplumber` lossless GFM table extraction + header-repeating parent splits + dual `table_summary` & `table_rows` children + Dense (`pgvector`) + Sparse (`tsvector`) RRF. |
| **6. Untrusted Third-Party Docs / Prompt Injection** (*"Written by other people"*) | **Architectural + Prompt + Output Egress** | Zero external tools on chat LLM (breaks lethal trifecta) + non-destructive ingestion scanner + XML tag escaping + Spotlighting `^` datamarking on flagged chunks + backend & UI blocking of raw HTML and external `![img](...)` (EchoLeak defense) + **"What's Inside"** overview drawer. |
| **7. True Hard Delete** (*"When I delete something, expect it gone"*) | **AbortController + ACID Cascade + Disk Unlink** | Aborts active ingestion job → `ON DELETE CASCADE` wipes versions/parents/children/vectors/FTS → DB `CHECK` constraint enforces `quoted_span IS NULL AND excerpt_snapshot IS NULL` on scrubbed citations → recursive physical file unlink. |
| **8. Multi-Tenant Vector Recall Starvation** | **Database Query Setting** | `SET LOCAL hnsw.iterative_scan = relaxed_order` on `pgvector 0.8+` prevents HNSW from returning 0 hits for small tenants sharing an index with large tenants. |

---

## 7. Production Repository Layout & Run Commands

### 7.1 Clean Monorepo Folder Tree

```text
virallens-doc-chat/
├── CLAUDE.md                                      # AI coding rules, SOLID constraints & architecture guardrails (submitted)
├── ARCHITECTURE.md                                # This production architecture specification
├── README.md                                      # Setup, architecture, trade-offs, non-goals, biggest risks & AI mistake caught
├── docker-compose.yml                             # One-command boot: postgres (pgvector 0.8+), parser-sidecar, backend, frontend
├── .env.example                                   # Complete env template with zero committed secrets
├── parser-sidecar/                                # Lightweight Python layout & table extractor microservice (:8001)
│   ├── Dockerfile                                 # Python 3.12-slim + PyMuPDF4LLM + pdfplumber
│   ├── requirements.txt                           # fastapi, uvicorn, pymupdf4llm, pdfplumber, python-multipart
│   └── app/
│       └── main.py                                # POST /parse (GFM tables, headings, offsets, scanned flag) & GET /health
├── backend/                                       # Express + TypeScript (strict: true, zero `any`) (:4000)
│   ├── Dockerfile                                 # Node 22-alpine multi-stage TypeScript build
│   ├── package.json                               # Scripts: dev, build, migrate, test, test:rag
│   ├── tsconfig.json                              # strict: true, noUncheckedIndexedAccess: true
│   ├── migrations/
│   │   └── 001_init_rls_pgvector.sql              # Complete 3NF DDL, pgvector HNSW, GIN FTS, app_user & FORCE RLS
│   ├── src/
│   │   ├── index.ts                               # Process bootstrap, pgvector/RLS self-check, orphan recovery, graceful shutdown
│   │   ├── config/
│   │   │   ├── env.ts                             # Zod-validated environment config & per-role AI provider routing
│   │   │   └── container.ts                       # Single Dependency Injection composition root
│   │   ├── domain/
│   │   │   ├── entities.ts                        # User, Document, DocumentVersion, ParentChunk, ChildChunk, Conversation, Message
│   │   │   ├── dtos.ts                            # Strict API request/response & SSE event contracts
│   │   │   └── errors.ts                          # DomainError hierarchy (NotFound, Conflict, Unauthorized, Validation, ExternalService)
│   │   ├── db/
│   │   │   ├── pool.ts                            # pg.Pool configured for restricted `app_user` role
│   │   │   ├── migrator.ts                        # Idempotent SQL migration runner (runs as `db_migrator`)
│   │   │   └── tenantTx.ts                        # TenantTransactionManager (SET LOCAL app.current_user_id)
│   │   ├── repositories/
│   │   │   ├── baseRepository.ts                  # Typed query helpers
│   │   │   ├── userRepository.ts                  # User creation & email lookup
│   │   │   ├── documentRepository.ts              # Logical document CRUD, filename conflict lookup & cascading hard delete
│   │   │   ├── documentVersionRepository.ts       # Pending version insert, stage updates & atomic v1→v2 activation
│   │   │   ├── chunkRepository.ts                 # Bulk Parent-Child insert, HNSW iterative + FTS hybrid search, parent fetch
│   │   │   └── chatRepository.ts                  # Conversations, messages, citations, hard-delete citation scrubbing & compaction
│   │   ├── gateways/
│   │   │   ├── storage/
│   │   │   │   ├── fileStorage.interface.ts       # IFileStorage abstraction
│   │   │   │   └── localDiskStorage.ts            # Tenant-prefixed disk storage with path-traversal protection
│   │   │   ├── parsers/
│   │   │   │   ├── parser.interface.ts            # IDocumentParser + ParsedDocument contracts
│   │   │   │   ├── sidecarPdfParser.ts            # HTTP adapter to parser-sidecar (:8001)
│   │   │   │   ├── docxParser.ts                  # Native .docx extractor
│   │   │   │   ├── plainTextParser.ts             # Native .txt / .md extractor
│   │   │   │   └── parserRegistry.ts              # Strategy dispatcher by verified MIME type
│   │   │   ├── chunker/
│   │   │   │   └── hierarchicalTableChunker.ts    # Parent-Child builder, header-repeating table splitter, dual table children
│   │   │   └── ai/
│   │   │       ├── interfaces.ts                  # ILLMProvider, IEmbeddingProvider, IRerankerProvider
│   │   │       ├── openaiCompatibleLlmClient.ts   # Unified Groq + OmniRoute streaming/completion client (gpt-oss scoped params)
│   │   │       ├── geminiLlmClient.ts             # Native Gemini client (background summaries, overview & compactor)
│   │   │       ├── geminiEmbeddingClient.ts       # 768-dim batched embedding client with retry backoff
│   │   │       ├── rerankerClient.ts              # Cohere/Jina cross-encoder + Groq JSON fallback reranker
│   │   │       └── providerFactory.ts             # Per-role .env factory (chat | rewrite | ingestion | compactor | judge)
│   │   ├── services/
│   │   │   ├── authService.ts                     # Argon2id hashing + HS256 JWT management
│   │   │   ├── documentService.ts                 # Upload orchestration, version conflict handling, streaming & hard delete
│   │   │   ├── ingestionPipelineService.ts        # Bounded async queue, AbortController registry & atomic activation
│   │   │   ├── promptSafetyService.ts             # Injection scanner, XML escaper, Spotlighting datamarker & egress blocker
│   │   │   ├── citationVerifierService.ts         # Short-handle map, 3-tier quote-to-span resolver & post-LLM refusal gate
│   │   │   ├── chatContextCompactor.ts            # Non-blocking background history compaction with Hot Tail cursor
│   │   │   └── ragOrchestratorService.ts          # Full hybrid RAG, RRF, rerank, abstention & SSE streaming orchestrator
│   │   └── api/
│   │       ├── app.ts                             # Express wiring (CORS, cookie-parser, routes, error handler)
│   │       ├── middleware/
│   │       │   ├── authGuard.ts                   # JWT cookie verification → req.userId
│   │       │   ├── validateZod.ts                 # Generic Zod request validator
│   │       │   ├── uploadGuard.ts                 # Multer + magic-byte + SHA-256 validator
│   │       │   └── errorHandler.ts                # Maps DomainError → standardized JSON error envelope
│   │       ├── controllers/
│   │       │   ├── authController.ts              # Thin HTTP adapter for auth routes
│   │       │   ├── documentController.ts          # Thin HTTP adapter for upload, list, versions, stream & delete
│   │       │   ├── chatController.ts              # Thin HTTP + SSE stream adapter for chat routes
│   │       │   └── healthController.ts            # Dependency & RLS health check endpoint
│   │       └── routes/                            # Express routers mounted under /api/v1
│   └── tests/
│       ├── unit/                                  # Unit tests: chunker, Spotlighting, citation span resolver, RRF
│       └── evals/                                 # 7-Scenario Adversarial Verification Suite (YAL pattern)
│           ├── fixtures/                          # Multi-page table PDF, Policy v1/v2 PDFs, poisoned prompt-injection PDF
│           ├── runAdversarialEvals.ts             # CLI runner (--tag, --compare) importing real Express services
│           └── results/                           # raw_{tag}.jsonl, summary_{tag}.json, EVAL_REPORT_{tag}.md
└── frontend/                                      # Next.js (App Router) + TypeScript + Tailwind CSS (:3000)
    ├── Dockerfile                                 # Node 22-alpine Next.js production image
    ├── package.json                               # next, react, tailwindcss, react-markdown, remark-gfm, lucide-react
    └── src/
        ├── lib/
        │   ├── api.ts                             # Typed REST client + SSE stream reader
        │   ├── types.ts                           # Shared frontend DTOs matching backend contracts
        │   └── safeMarkdown.ts                    # Strict react-markdown config (disables raw HTML & external <img>)
        ├── app/
        │   ├── layout.tsx                         # Root layout + Tailwind theme
        │   ├── login/page.tsx                     # Clean email/password login screen
        │   ├── signup/page.tsx                    # Account creation screen
        │   └── page.tsx                           # Protected 3-panel Workspace (Sidebar | Chat | Evidence Drawer)
        └── components/
            ├── DocumentSidebar.tsx                # Drag-drop upload, live stage pills, v2 badges, doc scope checkboxes, chat list
            ├── VersionConflictModal.tsx           # Prompt: "Upload as Version N" vs. "Keep Separate Document"
            ├── DeleteConfirmModal.tsx             # Explicit hard-delete confirmation warning
            ├── DocumentOverviewModal.tsx          # "What's Inside" summary, topics & injection warning badge
            ├── ChatPanel.tsx                      # Streaming chat, abstention cards, clickable `[1] Doc · v2 · p.14` pills
            └── EvidenceDrawer.tsx                 # Verbatim parent excerpt/table with highlighted span + PDF `#page=N` jump

```

### 7.2 Exact Local Run & Verification Commands

**1. Configure Environment (Zero Secrets Committed)**

```bash
cp .env.example .env
# Fill in: GROQ_API_KEY, GEMINI_API_KEY, JWT_SECRET (and optional COHERE_API_KEY / JINA_API_KEY)

```

**2. One-Command Full-Stack Launch (Reviewer Experience)**

```bash
docker compose up --build
# Postgres 17 (pgvector 0.8+) → :5432
# Python Layout Parser Sidecar → :8001
# Express TypeScript Backend   → :4000  (auto-runs migrations + RLS verification)
# Next.js Tailwind Frontend    → :3000  (open http://localhost:3000)

```

**3. Local Hot-Reload Development (Optional — Without Dockerizing Node)**

```bash
# Terminal 1: Start Postgres (pgvector) + Python Parser Sidecar
docker compose up postgres parser-sidecar

# Terminal 2: Migrate & run Express backend (:4000)
cd backend && npm install && npm run migrate && npm run dev

# Terminal 3: Run Next.js frontend (:3000)
cd frontend && npm install && npm run dev

```

**4. Run Unit Tests & 7-Scenario Adversarial Verification Suite**

```bash
cd backend
npm test                                                   # Fast unit tests (chunker, RRF, Spotlighting, span verifier)
npm run test:rag -- --tag v1-baseline                      # Full 7-scenario live adversarial suite against test DB
npm run test:rag -- --tag v2-post-fix --compare tests/evals/results/summary_v1-baseline.json

```

---

Next, would you like me to generate the companion **`IMPLEMENTATION_PLAN.md`** (broken into sequential, coding-agent-ready build phases with exact file-by-file instructions and verification gates) and your **`CLAUDE.md`** (the coding standards & AI setup file required in the ViralLens submission)?





Here are **6 clean, stage-by-stage visual maps** matching your exact **final Groq-only ViralLens architecture** (zero OmniRoute, zero Gemini, zero eval/compactor bloat). Every diagram is copy-paste ready for `README.md`, VS Code Markdown Preview, or **[mermaid.live](https://mermaid.live)** (where you can click **Full Screen** or export crisp PNG/SVG slides to show during your video).

---

### Map 1 — System Architecture Overview *(Show at 0:00 – 1:00)*

Shows the 4 components, single-origin proxy, Clean Architecture layers, and the exact 3 places Groq runs.

```mermaid
flowchart TB
    subgraph Client["1. Next.js + Tailwind (:3000) — Single Origin"]
        UI["Auth · Doc Library · Streaming Chat<br/>Highlighted Evidence Drawer · PDF #page=N Viewer"]
        PROXY["/api/* Proxy Route<br/>(Same-Origin HttpOnly Cookies + Unbuffered SSE)"]
        UI --> PROXY
    end

    subgraph Express["2. Express TypeScript API (:4000) — Clean Architecture"]
        MW["Middleware: AuthGuard (JWT) · Zod · Magic-Byte Guard · ErrorHandler"]
        CTRL["Thin Controllers (Zero Business Logic / Zero SQL)"]
        SVC["Services: Auth · Document · IngestionPipeline<br/>RagOrchestrator · PromptSafety · CitationVerifier"]
        REPO["Tenant-Scoped Repositories<br/>(TenantTransactionManager → SET LOCAL app.current_user_id)"]
        MW --> CTRL --> SVC --> REPO
    end

    subgraph Sidecar["3. Python ML Sidecar (:8001) — 100% Local CPU"]
        PARSE["PDF Parser: PyMuPDF4LLM + pdfplumber<br/>(GFM Tables · Cross-Page Stitcher · Scanned Check)"]
        EMB["Local ONNX Embeddings<br/>BAAI/bge-small-en-v1.5 (384-dim)"]
        RERANK["Local ONNX Cross-Encoder<br/>ms-marco-MiniLM-L-6-v2"]
    end

    subgraph Data["4. Single ACID Store + Private Disk"]
        PG[("PostgreSQL 17 + pgvector 0.8+<br/>FORCE ROW LEVEL SECURITY (app_user)<br/>Docs · Versions · Parents · Children (HNSW + GIN FTS) · Chats")]
        DISK[("Private Disk Storage<br/>storage/{userId}/{docId}/{verId}/")]
    end

    subgraph Groq["Groq Cloud (ONLY External API Key)"]
        G_CHAT["openai/gpt-oss-20b<br/>(Live Streaming Answers)"]
        G_HELP["qwen/qwen3.8-27b<br/>(Doc Overview + Turn 2+ Query Rewrite)"]
    end

    PROXY -- "REST + SSE" --> MW
    SVC --> PARSE & EMB & RERANK
    SVC --> DISK
    SVC --> G_CHAT & G_HELP
    REPO --> PG

```

---

### Map 2 — Stage 1: Upload, Table Parsing & Parent-Child Storage *(Show at 1:00 – 1:25)*

Shows how messy table-heavy PDFs are parsed, split into Parent + Child chunks, and indexed without freezing the UI.

```mermaid
flowchart TD
    A["User Uploads PDF / DOCX / MD / TXT"] --> B["UploadGuard: Verify Magic Bytes (%PDF-),<br/>Cap 25MB & Compute SHA-256"]
    B --> C{"Same filename or base_stem<br/>exists? (e.g. Policy_v1 vs Policy_v2)"}
    C -->|Yes & mode unset| C1["HTTP 409 VERSION_CONFLICT<br/>UI Modal: 'Upload as v2' or 'Keep Separate'"]
    C -->|No / Resolved| D["Lock Document Row FOR UPDATE<br/>Save Binary to Private Folder<br/>Insert Version (status='queued', is_active=FALSE)"]
    D --> E["Return HTTP 202 Accepted Immediately<br/>(UI Polls Live Stage Pill)"]

    D -.->|Async Queue + AbortController| F["1. Python Sidecar Parses PDF<br/>• Lossless GFM Markdown Tables (pdfplumber)<br/>• Cross-Page Table Stitcher<br/>• Per-Page Scanned & Encrypted PDF Check"]
    F --> G{"100% Scanned or<br/>Encrypted PDF?"}
    G -->|Yes| G1["Mark Version 'failed' With Clear Message<br/>(Existing v1 Stays Active & Untouched)"]
    G -->|No| H["2. HierarchicalTableChunker (Pure TS)<br/>• Parent Chunks: Full Sections (~900 tok) +<br/>  Intact / Header-Repeating Markdown Tables<br/>• Child Chunks: ~220-tok Prose Windows +<br/>  Deterministic Table Summary + Row Slices<br/>• Prepend Contextual Header [Doc | vN | Section | Page]"]
    H --> I["3. Non-Destructive Injection Scan (Tag Only)<br/>+ 1 Sandboxed Groq qwen3.8-27b Call<br/>for 'What's Inside' Overview"]
    I --> J["4. Local ONNX Batch Embeddings (384-dim)<br/>Zero API Cost · Zero Rate Limits"]
    J --> K["5. Single ACID PostgreSQL Transaction<br/>Insert Parents & Children (HNSW + Dual FTS)<br/>Activate Version → Status: Ready"]

```

---

### Map 3 — Stage 2: Hybrid RAG Retrieval, Abstention & Verified Citations *(Show at 1:25 – 1:55)*

Shows the exact question-to-answer pipeline, pre-LLM abstention gate, Groq streaming, and quote-to-span highlighting.

```mermaid
flowchart TD
    Q["User Question + Optional Doc Scope"] --> T{"Turn 2+ Follow-Up?"}
    T -->|Yes| RW["Groq qwen3.8-27b<br/>Rewrite to Standalone Query"]
    T -->|No — Turn 1| EMB["Local ONNX Embed Query (384-dim)<br/>(0ms Rewrite Overhead)"]
    RW --> EMB

    EMB --> TX["PostgreSQL RLS Transaction<br/>SET LOCAL app.current_user_id<br/>SET LOCAL hnsw.iterative_scan = relaxed_order"]
    TX --> DENSE["Dense Vector Top-25<br/>(pgvector HNSW · is_active=TRUE)"]
    TX --> SPARSE["Sparse Keyword Top-25<br/>(Dual english + simple FTS · is_active=TRUE)"]

    DENSE & SPARSE --> RRF["Reciprocal Rank Fusion (k=60)<br/>Merge → Top 20 Distinct Child Chunks"]
    RRF --> RR["Local ONNX Cross-Encoder Reranker<br/>Calibrated Relevance Score [0.0 to 1.0]"]

    RR --> GATE{"0 Hits OR<br/>Top Score below 0.15?"}
    GATE -->|Yes — Pre-LLM Gate| REF["Instant Honest Refusal<br/>(0 Groq Calls · Zero Hallucination)"]
    GATE -->|No — Confident| EXP["Permission-Safe Parent Expansion<br/>Max Child Score + Multi-Doc Diversity Floor<br/>Pull Full Intact Tables (Up to 6 Parents / 4.5K tok)"]

    EXP --> PROMPT["PromptSafetyService Builds 3-Block Prompt<br/>• Grounding + Near-Miss 'Tier 4' Rule<br/>• Last 6 Turns (Outdated Citations Tagged)<br/>• Escaped &lt;untrusted_source&gt; + Spotlighting"]
    PROMPT --> GROQ["Groq openai/gpt-oss-20b (SSE Stream)<br/>20-Char Tail Buffer Hides &lt;citations_json&gt;"]
    GROQ --> VER["CitationVerifierService (Pure TS)<br/>1. Drop Fake Handles (only S1..Sk allowed)<br/>2. 3-Tier Quote → [highlight_start, highlight_end)<br/>3. Strip HTML &amp; External Markdown Images<br/>4. Post-LLM Gate: 0 Valid Citations → Refusal"]
    VER --> UI["Save Verified Citations + Render [1] Pills<br/>Evidence Drawer (Yellow Highlight) + PDF #page=N"]

```

---

### Map 4 — Stage 3: Atomic Versioning (`v1 → v2`, Zero Stale Leaks) *(Show at 1:55 – 2:20)*

Shows all 4 protections that prevent old `v1` data from ever creeping back into answers.

```mermaid
sequenceDiagram
    participant U as User (Alice)
    participant UI as Next.js UI
    participant API as Express Backend
    participant PG as PostgreSQL 17 (ACID)

    Note over U,PG: Initial State: Acme_Policy v1 ("14 days") is Active
    U->>UI: Uploads Acme_Policy_v2.pdf ("30 days")
    UI->>API: POST /api/v1/documents/upload
    API-->>UI: 409 VERSION_CONFLICT (base_stem matched)
    U->>UI: Clicks "Upload as Version 2"
    UI->>API: Re-sends with conflict_mode="new_version"
    API->>PG: Create v2 (status='queued', is_active=FALSE)
    API-->>UI: 202 Accepted (v1 stays live · UI shows "v2 is indexing" banner)

    Note over API: Async Parse → Chunk → Local ONNX Embed (v2)

    rect rgb(235, 248, 255)
        Note over API,PG: SINGLE ACID TRANSACTION (Zero Mixed v1/v2 State)
        API->>PG: 1. UPDATE v1 → status='superseded', is_active=FALSE
        API->>PG: 2. DELETE FROM parent_chunks WHERE version_id=v1<br/>(Physically purges v1 chunks from HNSW & GIN!)
        API->>PG: 3. INSERT v2 parents & children (is_active=TRUE)
        API->>PG: 4. UPDATE v2 → status='ready', is_active=TRUE<br/>(Enforced by UNIQUE partial index)
    end

    U->>UI: Asks in SAME Chat: "What is the refund window now?"
    API->>API: Tags earlier v1 assistant turn in history as<br/>[OUTDATED — DO NOT REUSE FACTS]
    API->>PG: Hybrid Search returns ONLY v2 chunks
    API-->>UI: Streams "30 days" citing [1] Acme_Policy · v2

```

---

### Map 5 — Stage 4: Privacy & Prompt Injection Defense *(Show at 2:20 – 2:40)*

Shows how multi-tenant isolation and untrusted third-party documents are locked down at the database, prompt, and UI layers.

```mermaid
flowchart LR
    subgraph Privacy["MULTI-TENANT PRIVACY (3 Independent Walls)"]
        P1["Wall 1: AuthGuard<br/>HttpOnly JWT Cookie → req.userId<br/>(Never trusts body/params)"]
        P2["Wall 2: TenantTransactionManager<br/>SET LOCAL app.current_user_id<br/>(Scoped per transaction, pool-safe)"]
        P3["Wall 3: PostgreSQL FORCE RLS<br/>Restricted app_user (NOBYPASSRLS)<br/>Enforced on ALL 7 tables + PDF Stream"]
        P1 --> P2 --> P3
    end

    subgraph Injection["UNTRUSTED DOCUMENT DEFENSE (4 Layers)"]
        I1["Layer 1: Zero External Tools<br/>Chat LLM has NO web, email, or DB tools<br/>(Breaks 'Lethal Trifecta')"]
        I2["Layer 2: Non-Destructive Tagging<br/>Flags 'ignore previous instructions' &amp;<br/>hidden text in Overview without dropping data"]
        I3["Layer 3: XML Sandboxing + Spotlighting<br/>Escapes closing tags + applies ^ datamarking<br/>on flagged &lt;untrusted_source&gt; blocks"]
        I4["Layer 4: EchoLeak Egress Blocker<br/>Backend &amp; Next.js strip raw HTML and<br/>block external ![img](https://...) leaks"]
        I1 --> I2 --> I3 --> I4
    end

```

---

### Map 6 — Stage 5: Verifiable Cascading Hard Delete *(Show at 2:40 – 2:55)*

Shows why deleting a document leaves literally zero searchable text, vectors, cached quotes, or raw files behind.

```mermaid
flowchart LR
    DEL["User Clicks Delete<br/>DELETE /api/v1/documents/:id"] --> S1["1. Abort In-Flight Job<br/>AbortController stops any active<br/>parsing/embedding immediately"]
    S1 --> S2["2. Scrub Past Chat Citations<br/>Inside RLS Tx: SET quoted_span=NULL,<br/>excerpt_snapshot=NULL,<br/>is_source_deleted=TRUE"]
    S2 --> S3["3. ACID Cascade Delete<br/>DELETE FROM documents<br/>Cascades → versions → parents →<br/>children (wipes HNSW vectors + FTS)"]
    S3 --> S4["4. Physical Disk Purge<br/>Recursively unlink<br/>storage/{userId}/{docId}/"]
    S4 --> S5["5. Mid-Stream Race Guard<br/>Any finishing chat stream re-checks<br/>doc existence before saving citations"]
    S5 --> RESULT["Result: 0 DB Rows · 0 Vectors<br/>0 Disk Files · Re-Asking Abstains"]

```

---
