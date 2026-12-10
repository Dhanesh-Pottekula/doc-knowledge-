export type VersionStatus =
  | 'queued'
  | 'parsing'
  | 'chunking'
  | 'embedding'
  | 'ready'
  | 'superseded'
  | 'failed';

export type ChunkType = 'text' | 'table';
export type ChildKind = 'prose_window' | 'table_summary' | 'table_rows';
export type MessageRole = 'user' | 'assistant';

export interface DocumentOverview {
  summary_bullets: string[];
  topics: string[];
  injection_warnings: string[];
}

export interface UserEntity {
  id: string;
  email: string;
  password_hash: string;
  created_at: Date;
}

export interface DocumentEntity {
  id: string;
  user_id: string;
  title: string;
  normalized_filename: string;
  base_stem: string;
  created_at: Date;
  updated_at: Date;
}

export interface DocumentVersionEntity {
  id: string;
  user_id: string;
  document_id: string;
  version_number: number;
  sha256_hash: string;
  original_filename: string;
  mime_type: string;
  file_size_bytes: number;
  storage_key: string;
  status: VersionStatus;
  is_active: boolean;
  page_count: number;
  table_count: number;
  unreadable_pages_json: number[];
  overview_json: DocumentOverview;
  error_message: string | null;
  created_at: Date;
  activated_at: Date | null;
}

export interface ParentChunkEntity {
  id: string;
  user_id: string;
  document_id: string;
  version_id: string;
  chunk_ordinal: number;
  chunk_type: ChunkType;
  page_start: number;
  page_end: number;
  section_path: string;
  char_start: number;
  char_end: number;
  verbatim_text: string;
  injection_risk_flag: boolean;
  safety_notes_json: string[];
  token_count: number;
}

export interface ChildChunkEntity {
  id: string;
  user_id: string;
  document_id: string;
  version_id: string;
  parent_chunk_id: string;
  is_active: boolean;
  child_kind: ChildKind;
  search_text: string;
  embedding: number[];
}

export interface ConversationEntity {
  id: string;
  user_id: string;
  title: string;
  compacted_summary: string | null;
  compacted_up_to_message_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface MessageEntity {
  id: string;
  user_id: string;
  conversation_id: string;
  role: MessageRole;
  content: string;
  is_abstention: boolean;
  scoped_document_ids_json: string[] | null;
  retrieval_telemetry_json: Record<string, unknown>;
  created_at: Date;
}

export interface MessageCitationEntity {
  id: string;
  user_id: string;
  message_id: string;
  document_id: string | null;
  version_id: string | null;
  parent_chunk_id: string | null;
  citation_index: number;
  handle: string;
  document_title: string;
  version_number: number;
  page_start: number;
  section_path: string;
  chunk_type: ChunkType;
  quoted_span: string | null;
  highlight_start: number | null;
  highlight_end: number | null;
  excerpt_snapshot: string | null;
  is_source_deleted: boolean;
}
