import type { Pool, PoolClient } from 'pg';
import type {
  DocumentOverview,
  DocumentVersionEntity,
  VersionStatus,
} from '../domain/entities.js';
import { BaseRepository } from './baseRepository.js';

export interface CreatePendingVersionInput {
  id: string;
  userId: string;
  documentId: string;
  sha256Hash: string;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  storageKey: string;
}

export interface ActivationStats {
  pageCount: number;
  tableCount: number;
  unreadablePages: number[];
  overview: DocumentOverview;
}

export class DocumentVersionRepository extends BaseRepository {
  async findActiveByDocumentId(
    client: PoolClient,
    documentId: string
  ): Promise<DocumentVersionEntity | null> {
    return this.queryOne<DocumentVersionEntity>(
      client,
      `SELECT * FROM document_versions
       WHERE document_id = $1 AND is_active = TRUE
       LIMIT 1`,
      [documentId]
    );
  }

  async getNextVersionNumber(
    client: PoolClient,
    documentId: string
  ): Promise<number> {
    const row = await this.queryOne<{ next_ver: number }>(
      client,
      `SELECT COALESCE(MAX(version_number), 0) + 1 AS next_ver
       FROM document_versions
       WHERE document_id = $1`,
      [documentId]
    );
    return row?.next_ver ?? 1;
  }

  async createPending(
    client: PoolClient,
    input: CreatePendingVersionInput,
    versionNumber: number
  ): Promise<DocumentVersionEntity> {
    const row = await this.queryOne<DocumentVersionEntity>(
      client,
      `INSERT INTO document_versions (
         id, user_id, document_id, version_number, sha256_hash,
         original_filename, mime_type, file_size_bytes, storage_key,
         status, is_active
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'queued', FALSE)
       RETURNING *`,
      [
        input.id,
        input.userId,
        input.documentId,
        versionNumber,
        input.sha256Hash,
        input.originalFilename,
        input.mimeType,
        input.fileSizeBytes,
        input.storageKey,
      ]
    );
    if (!row) {
      throw new Error('Failed to insert pending document version');
    }
    return row;
  }

  async updateStage(
    client: PoolClient,
    versionId: string,
    status: VersionStatus,
    errorMessage: string | null = null
  ): Promise<void> {
    await client.query(
      `UPDATE document_versions
       SET status = $2, error_message = $3
       WHERE id = $1`,
      [versionId, status, errorMessage]
    );
  }

  async activateVersionAtomically(
    client: PoolClient,
    documentId: string,
    newVersionId: string,
    stats: ActivationStats
  ): Promise<void> {
    // 1. Find prior active version ID
    const prev = await this.queryOne<{ id: string }>(
      client,
      `SELECT id FROM document_versions
       WHERE document_id = $1 AND is_active = TRUE
       LIMIT 1`,
      [documentId]
    );

    if (prev && prev.id !== newVersionId) {
      // 2. Mark prior active version superseded & inactive
      await client.query(
        `UPDATE document_versions
         SET status = 'superseded', is_active = FALSE
         WHERE id = $1`,
        [prev.id]
      );

      // 3. Physically DELETE old parent_chunks (cascades all v1 child_chunks out of HNSW & GIN)
      await client.query(
        `DELETE FROM parent_chunks WHERE version_id = $1`,
        [prev.id]
      );
    }

    // 4. Mark newVersionId ready & active
    await client.query(
      `UPDATE document_versions
       SET status = 'ready',
           is_active = TRUE,
           activated_at = NOW(),
           page_count = $2,
           table_count = $3,
           unreadable_pages_json = $4::jsonb,
           overview_json = $5::jsonb,
           error_message = NULL
       WHERE id = $1`,
      [
        newVersionId,
        stats.pageCount,
        stats.tableCount,
        JSON.stringify(stats.unreadablePages),
        JSON.stringify(stats.overview),
      ]
    );

    // 5. Mark child_chunks of newVersionId active
    await client.query(
      `UPDATE child_chunks
       SET is_active = TRUE
       WHERE version_id = $1`,
      [newVersionId]
    );

    // 6. Touch document updated_at
    await client.query(
      `UPDATE documents SET updated_at = NOW() WHERE id = $1`,
      [documentId]
    );

    // 7. Invalidate compacted_summary for any conversation that previously cited this document
    await client.query(
      `UPDATE conversations c
       SET compacted_summary = NULL,
           compacted_up_to_message_id = NULL
       WHERE EXISTS (
         SELECT 1
         FROM messages m
         JOIN message_citations mc ON mc.message_id = m.id
         WHERE m.conversation_id = c.id
           AND mc.document_id = $1
       )`,
      [documentId]
    );
  }

  async listByDocument(
    client: PoolClient,
    documentId: string
  ): Promise<DocumentVersionEntity[]> {
    return this.query<DocumentVersionEntity>(
      client,
      `SELECT * FROM document_versions
       WHERE document_id = $1
       ORDER BY version_number DESC`,
      [documentId]
    );
  }

  async getForDownload(
    client: PoolClient,
    documentId: string,
    versionId: string
  ): Promise<DocumentVersionEntity | null> {
    return this.queryOne<DocumentVersionEntity>(
      client,
      `SELECT * FROM document_versions
       WHERE document_id = $1 AND id = $2`,
      [documentId, versionId]
    );
  }

  async countByDocument(
    client: PoolClient,
    documentId: string
  ): Promise<number> {
    const row = await this.queryOne<{ cnt: string }>(
      client,
      `SELECT COUNT(*)::text AS cnt FROM document_versions WHERE document_id = $1`,
      [documentId]
    );
    return Number(row?.cnt ?? 0);
  }

  async failOrphanedJobsOnBoot(migratorPool: Pool): Promise<number> {
    const res = await migratorPool.query(
      `UPDATE document_versions
       SET status = 'failed',
           error_message = 'Interrupted by server restart; please re-upload'
       WHERE status IN ('queued', 'parsing', 'chunking', 'embedding')`
    );
    return res.rowCount ?? 0;
  }
}
