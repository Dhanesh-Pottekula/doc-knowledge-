export type VersionStatus =
  | 'queued'
  | 'parsing'
  | 'chunking'
  | 'embedding'
  | 'ready'
  | 'superseded'
  | 'failed';

export interface DocumentOverview {
  summary_bullets: string[];
  topics: string[];
  injection_warnings: string[];
}

export interface DocumentVersionDTO {
  id: string;
  version_number: number;
  status: VersionStatus;
  is_active: boolean;
  sha256_hash: string;
  original_filename: string;
  mime_type: string;
  file_size_bytes: number;
  page_count: number;
  table_count: number;
  unreadable_pages: number[];
  overview: DocumentOverview;
  error_message: string | null;
  created_at: string;
  activated_at: string | null;
}

export interface DocumentWithActiveVersionDTO {
  id: string;
  title: string;
  normalized_filename: string;
  base_stem: string;
  created_at: string;
  updated_at: string;
  active_version: DocumentVersionDTO | null;
  indexing_version: DocumentVersionDTO | null;
  version_history_count: number;
}

export interface UploadOutcomeDTO {
  document_id: string;
  version_id: string;
  title: string;
  version_number: number;
  status: VersionStatus;
  deduplicated: boolean;
}

export interface VerifiedCitationDTO {
  id?: string;
  citation_index: number;
  handle: string;
  document_id: string | null;
  version_id: string | null;
  parent_chunk_id: string | null;
  document_title: string;
  version_number: number;
  page_start: number;
  section_path: string;
  chunk_type: 'text' | 'table';
  quoted_span: string | null;
  highlight_start: number | null;
  highlight_end: number | null;
  excerpt_snapshot: string | null;
  pdf_deep_link: string | null;
  is_source_deleted: boolean;
  is_version_superseded?: boolean;
}

export interface ChatMessageDTO {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  content: string;
  is_abstention: boolean;
  citations: VerifiedCitationDTO[];
  created_at: string;
}

export interface ConversationDTO {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface AuthUserDTO {
  id: string;
  email: string;
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    request_id: string;
    details?: Record<string, unknown>;
  };
}
