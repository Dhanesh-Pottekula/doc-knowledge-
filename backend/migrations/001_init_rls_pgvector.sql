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
        CREATE ROLE app_user LOGIN PASSWORD 'app_user_dev_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. USERS (Global auth table — queried via email/id only by UserRepository)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email           CITEXT NOT NULL UNIQUE,
    password_hash   TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. DOCUMENTS (Logical document container across versions)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS documents (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title               TEXT NOT NULL CHECK (char_length(trim(title)) > 0),
    normalized_filename TEXT NOT NULL,
    base_stem           TEXT NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 3. DOCUMENT_VERSIONS (Immutable physical upload + lifecycle state)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS document_versions (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id             UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    version_number          INTEGER NOT NULL CHECK (version_number >= 1),
    sha256_hash             TEXT NOT NULL CHECK (char_length(sha256_hash) = 64),
    original_filename       TEXT NOT NULL,
    mime_type               TEXT NOT NULL,
    file_size_bytes         BIGINT NOT NULL CHECK (file_size_bytes > 0),
    storage_key             TEXT NOT NULL UNIQUE,
    status                  TEXT NOT NULL DEFAULT 'queued'
                            CHECK (status IN ('queued', 'parsing', 'chunking', 'embedding', 'ready', 'superseded', 'failed')),
    is_active               BOOLEAN NOT NULL DEFAULT FALSE,
    page_count              INTEGER NOT NULL DEFAULT 0 CHECK (page_count >= 0),
    table_count             INTEGER NOT NULL DEFAULT 0 CHECK (table_count >= 0),
    unreadable_pages_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
    overview_json           JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_message           TEXT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    activated_at            TIMESTAMPTZ,
    UNIQUE (document_id, version_number),
    CHECK (NOT is_active OR status = 'ready')
);

-- Invariant: At most ONE active version per logical document at any instant
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_active_version_per_doc
    ON document_versions(document_id)
    WHERE is_active = TRUE;

-- ----------------------------------------------------------------------------
-- 4. PARENT_CHUNKS (Generation unit: coherent sections & intact GFM tables)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS parent_chunks (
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
CREATE TABLE IF NOT EXISTS child_chunks (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document_id         UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    version_id          UUID NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
    parent_chunk_id     UUID NOT NULL REFERENCES parent_chunks(id) ON DELETE CASCADE,
    is_active           BOOLEAN NOT NULL DEFAULT FALSE,
    child_kind          TEXT NOT NULL CHECK (child_kind IN ('prose_window', 'table_summary', 'table_rows')),
    search_text         TEXT NOT NULL CHECK (char_length(search_text) > 0),
    embedding           vector(384) NOT NULL,
    fts_vector          TSVECTOR GENERATED ALWAYS AS (
                            to_tsvector('english', search_text) || to_tsvector('simple', search_text)
                        ) STORED
);

-- ----------------------------------------------------------------------------
-- 6. CONVERSATIONS, MESSAGES & VERIFIED MESSAGE_CITATIONS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS conversations (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title                       TEXT NOT NULL DEFAULT 'New Chat',
    compacted_summary           TEXT,
    compacted_up_to_message_id  UUID,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS messages (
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

CREATE TABLE IF NOT EXISTS message_citations (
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
CREATE INDEX IF NOT EXISTS idx_documents_user_normname    ON documents(user_id, normalized_filename);
CREATE INDEX IF NOT EXISTS idx_documents_user_basestem    ON documents(user_id, base_stem);
CREATE INDEX IF NOT EXISTS idx_versions_doc_created       ON document_versions(document_id, version_number DESC);
CREATE INDEX IF NOT EXISTS idx_parent_chunks_version      ON parent_chunks(version_id, chunk_ordinal);
CREATE INDEX IF NOT EXISTS idx_child_chunks_tenant_active ON child_chunks(user_id, is_active, document_id);
CREATE INDEX IF NOT EXISTS idx_child_chunks_parent        ON child_chunks(parent_chunk_id);
CREATE INDEX IF NOT EXISTS idx_child_chunks_fts_gin       ON child_chunks USING GIN (fts_vector);
CREATE INDEX IF NOT EXISTS idx_child_chunks_vec_hnsw      ON child_chunks USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);
CREATE INDEX IF NOT EXISTS idx_messages_conv_created      ON messages(conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_citations_document_id      ON message_citations(document_id) WHERE document_id IS NOT NULL;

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
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I;', tbl, tbl);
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
