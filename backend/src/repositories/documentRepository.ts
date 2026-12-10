import type { PoolClient } from 'pg';
import type {
  DocumentEntity,
  DocumentOverview,
  VersionStatus,
} from '../domain/entities.js';
import type {
  DocumentVersionDTO,
  DocumentWithActiveVersionDTO,
} from '../domain/dtos.js';
import { BaseRepository } from './baseRepository.js';

interface DocWithVersionsRow {
  id: string;
  title: string;
  normalized_filename: string;
  base_stem: string;
  created_at: Date;
  updated_at: Date;
  version_history_count: string;
  av_id: string | null;
  av_version_number: number | null;
  av_status: VersionStatus | null;
  av_is_active: boolean | null;
  av_sha256_hash: string | null;
  av_original_filename: string | null;
  av_mime_type: string | null;
  av_file_size_bytes: string | null;
  av_page_count: number | null;
  av_table_count: number | null;
  av_unreadable_pages_json: number[] | null;
  av_overview_json: DocumentOverview | null;
  av_error_message: string | null;
  av_created_at: Date | null;
  av_activated_at: Date | null;
  iv_id: string | null;
  iv_version_number: number | null;
  iv_status: VersionStatus | null;
  iv_is_active: boolean | null;
  iv_sha256_hash: string | null;
  iv_original_filename: string | null;
  iv_mime_type: string | null;
  iv_file_size_bytes: string | null;
  iv_page_count: number | null;
  iv_table_count: number | null;
  iv_unreadable_pages_json: number[] | null;
  iv_overview_json: DocumentOverview | null;
  iv_error_message: string | null;
  iv_created_at: Date | null;
  iv_activated_at: Date | null;
}

function mapVersionSlice(
  prefix: 'av' | 'iv',
  row: DocWithVersionsRow
): DocumentVersionDTO | null {
  const id = row[`${prefix}_id`];
  if (!id) return null;

  const defaultOverview: DocumentOverview = {
    summary_bullets: [],
    topics: [],
    injection_warnings: [],
  };

  return {
    id,
    version_number: row[`${prefix}_version_number`] ?? 1,
    status: row[`${prefix}_status`] ?? 'queued',
    is_active: row[`${prefix}_is_active`] ?? false,
    sha256_hash: row[`${prefix}_sha256_hash`] ?? '',
    original_filename: row[`${prefix}_original_filename`] ?? '',
    mime_type: row[`${prefix}_mime_type`] ?? '',
    file_size_bytes: Number(row[`${prefix}_file_size_bytes`] ?? 0),
    page_count: row[`${prefix}_page_count`] ?? 0,
    table_count: row[`${prefix}_table_count`] ?? 0,
    unreadable_pages: row[`${prefix}_unreadable_pages_json`] ?? [],
    overview: row[`${prefix}_overview_json`] ?? defaultOverview,
    error_message: row[`${prefix}_error_message`] ?? null,
    created_at: (row[`${prefix}_created_at`] ?? new Date()).toISOString(),
    activated_at: row[`${prefix}_activated_at`]
      ? row[`${prefix}_activated_at`]!.toISOString()
      : null,
  };
}

export class DocumentRepository extends BaseRepository {
  async listWithActiveAndLatestVersions(
    client: PoolClient
  ): Promise<DocumentWithActiveVersionDTO[]> {
    const rows = await this.query<DocWithVersionsRow>(
      client,
      `SELECT
         d.id,
         d.title,
         d.normalized_filename,
         d.base_stem,
         d.created_at,
         d.updated_at,
         (SELECT COUNT(*)::text FROM document_versions dv WHERE dv.document_id = d.id) AS version_history_count,
         av.id AS av_id,
         av.version_number AS av_version_number,
         av.status AS av_status,
         av.is_active AS av_is_active,
         av.sha256_hash AS av_sha256_hash,
         av.original_filename AS av_original_filename,
         av.mime_type AS av_mime_type,
         av.file_size_bytes::text AS av_file_size_bytes,
         av.page_count AS av_page_count,
         av.table_count AS av_table_count,
         av.unreadable_pages_json AS av_unreadable_pages_json,
         av.overview_json AS av_overview_json,
         av.error_message AS av_error_message,
         av.created_at AS av_created_at,
         av.activated_at AS av_activated_at,
         iv.id AS iv_id,
         iv.version_number AS iv_version_number,
         iv.status AS iv_status,
         iv.is_active AS iv_is_active,
         iv.sha256_hash AS iv_sha256_hash,
         iv.original_filename AS iv_original_filename,
         iv.mime_type AS iv_mime_type,
         iv.file_size_bytes::text AS iv_file_size_bytes,
         iv.page_count AS iv_page_count,
         iv.table_count AS iv_table_count,
         iv.unreadable_pages_json AS iv_unreadable_pages_json,
         iv.overview_json AS iv_overview_json,
         iv.error_message AS iv_error_message,
         iv.created_at AS iv_created_at,
         iv.activated_at AS iv_activated_at
       FROM documents d
       LEFT JOIN LATERAL (
         SELECT * FROM document_versions
         WHERE document_id = d.id AND is_active = TRUE
         LIMIT 1
       ) av ON TRUE
       LEFT JOIN LATERAL (
         SELECT * FROM document_versions
         WHERE document_id = d.id
           AND is_active = FALSE
           AND (av.id IS NULL OR version_number > av.version_number)
         ORDER BY version_number DESC
         LIMIT 1
       ) iv ON TRUE
       ORDER BY d.updated_at DESC`
    );

    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      normalized_filename: row.normalized_filename,
      base_stem: row.base_stem,
      created_at: row.created_at.toISOString(),
      updated_at: row.updated_at.toISOString(),
      active_version: mapVersionSlice('av', row),
      indexing_version: mapVersionSlice('iv', row),
      version_history_count: Number(row.version_history_count),
    }));
  }

  async findByStemOrFilename(
    client: PoolClient,
    normalizedFilename: string,
    baseStem: string
  ): Promise<DocumentEntity | null> {
    return this.queryOne<DocumentEntity>(
      client,
      `SELECT id, user_id, title, normalized_filename, base_stem, created_at, updated_at
       FROM documents
       WHERE normalized_filename = $1 OR base_stem = $2
       ORDER BY CASE WHEN normalized_filename = $1 THEN 0 ELSE 1 END, updated_at DESC
       LIMIT 1`,
      [normalizedFilename, baseStem]
    );
  }

  async findById(
    client: PoolClient,
    documentId: string
  ): Promise<DocumentEntity | null> {
    return this.queryOne<DocumentEntity>(
      client,
      `SELECT id, user_id, title, normalized_filename, base_stem, created_at, updated_at
       FROM documents
       WHERE id = $1`,
      [documentId]
    );
  }

  async lockForUpdate(
    client: PoolClient,
    documentId: string
  ): Promise<boolean> {
    const row = await this.queryOne<{ id: string }>(
      client,
      `SELECT id FROM documents WHERE id = $1 FOR UPDATE`,
      [documentId]
    );
    return row !== null;
  }

  async create(
    client: PoolClient,
    userId: string,
    title: string,
    normalizedFilename: string,
    baseStem: string
  ): Promise<DocumentEntity> {
    const row = await this.queryOne<DocumentEntity>(
      client,
      `INSERT INTO documents (user_id, title, normalized_filename, base_stem)
       VALUES ($1, $2, $3, $4)
       RETURNING id, user_id, title, normalized_filename, base_stem, created_at, updated_at`,
      [userId, title, normalizedFilename, baseStem]
    );
    if (!row) {
      throw new Error('Failed to create document');
    }
    return row;
  }

  async touchUpdatedAt(client: PoolClient, documentId: string): Promise<void> {
    await client.query(
      `UPDATE documents SET updated_at = NOW() WHERE id = $1`,
      [documentId]
    );
  }

  async hardDelete(client: PoolClient, documentId: string): Promise<boolean> {
    const row = await this.queryOne<{ id: string }>(
      client,
      `DELETE FROM documents WHERE id = $1 RETURNING id`,
      [documentId]
    );
    return row !== null;
  }
}
