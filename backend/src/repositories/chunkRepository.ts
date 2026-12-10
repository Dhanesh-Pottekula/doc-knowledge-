import type { PoolClient } from 'pg';
import pgvector from 'pgvector';
import type {
  ChildChunkEntity,
  ChildKind,
  ChunkType,
  DocumentOverview,
  ParentChunkEntity,
} from '../domain/entities.js';
import { BaseRepository } from './baseRepository.js';

export interface HybridCandidate {
  child_id: string;
  parent_chunk_id: string;
  document_id: string;
  version_id: string;
  child_kind: ChildKind;
  search_text: string;
  rank: number;
  score: number;
}

export interface ParentChunkWithMeta {
  id: string;
  document_id: string;
  version_id: string;
  document_title: string;
  version_number: number;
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

export interface ActiveDocumentOverview {
  document_id: string;
  title: string;
  version_number: number;
  overview: DocumentOverview;
}

export class ChunkRepository extends BaseRepository {
  async bulkInsertHierarchy(
    client: PoolClient,
    parents: ParentChunkEntity[],
    children: ChildChunkEntity[]
  ): Promise<void> {
    if (parents.length === 0) return;

    // Multi-row parameterized insert for parents (batch of 100)
    const PARENT_BATCH = 100;
    for (let i = 0; i < parents.length; i += PARENT_BATCH) {
      const slice = parents.slice(i, i + PARENT_BATCH);
      const values: unknown[] = [];
      const placeholders: string[] = [];

      slice.forEach((p, idx) => {
        const base = idx * 14;
        placeholders.push(
          `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14}::jsonb)`
        );
        values.push(
          p.id,
          p.user_id,
          p.document_id,
          p.version_id,
          p.chunk_ordinal,
          p.chunk_type,
          p.page_start,
          p.page_end,
          p.section_path,
          p.char_start,
          p.char_end,
          p.verbatim_text,
          p.injection_risk_flag,
          JSON.stringify(p.safety_notes_json)
        );
      });

      // Note: token_count is column 15
      const placeholdersWithTokens = slice.map((p, idx) => {
        const base = idx * 15;
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 12}, $${base + 13}, $${base + 14}::jsonb, $${base + 15})`;
      });
      const flatValues: unknown[] = [];
      for (const p of slice) {
        flatValues.push(
          p.id,
          p.user_id,
          p.document_id,
          p.version_id,
          p.chunk_ordinal,
          p.chunk_type,
          p.page_start,
          p.page_end,
          p.section_path,
          p.char_start,
          p.char_end,
          p.verbatim_text,
          p.injection_risk_flag,
          JSON.stringify(p.safety_notes_json),
          p.token_count
        );
      }
      void values;
      void placeholders;

      await client.query(
        `INSERT INTO parent_chunks (
           id, user_id, document_id, version_id, chunk_ordinal,
           chunk_type, page_start, page_end, section_path, char_start,
           char_end, verbatim_text, injection_risk_flag, safety_notes_json, token_count
         ) VALUES ${placeholdersWithTokens.join(', ')}`,
        flatValues
      );
    }

    // Multi-row parameterized insert for children (batch of 100)
    const CHILD_BATCH = 100;
    for (let i = 0; i < children.length; i += CHILD_BATCH) {
      const slice = children.slice(i, i + CHILD_BATCH);
      const flatValues: unknown[] = [];
      const placeholders = slice.map((c, idx) => {
        const base = idx * 9;
        flatValues.push(
          c.id,
          c.user_id,
          c.document_id,
          c.version_id,
          c.parent_chunk_id,
          c.is_active,
          c.child_kind,
          c.search_text,
          pgvector.toSql(c.embedding)
        );
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}::vector)`;
      });

      await client.query(
        `INSERT INTO child_chunks (
           id, user_id, document_id, version_id, parent_chunk_id,
           is_active, child_kind, search_text, embedding
         ) VALUES ${placeholders.join(', ')}`,
        flatValues
      );
    }
  }

  async hybridSearch(
    client: PoolClient,
    queryVec: number[],
    queryText: string,
    scopeDocIds?: string[],
    limit = 25
  ): Promise<{ denseHits: HybridCandidate[]; sparseHits: HybridCandidate[] }> {
    // Prevent HNSW small-tenant starvation in pgvector 0.8+
    await client.query('SET LOCAL hnsw.iterative_scan = relaxed_order;');

    const vecSql = pgvector.toSql(queryVec);
    const hasScope = Boolean(scopeDocIds && scopeDocIds.length > 0);
    const scopeFilter = hasScope ? 'AND document_id = ANY($3::uuid[])' : '';
    const denseParams: unknown[] = hasScope
      ? [vecSql, limit, scopeDocIds]
      : [vecSql, limit];

    const denseRows = await this.query<{
      child_id: string;
      parent_chunk_id: string;
      document_id: string;
      version_id: string;
      child_kind: ChildKind;
      search_text: string;
      cosine_sim: number;
    }>(
      client,
      `SELECT
         id AS child_id,
         parent_chunk_id,
         document_id,
         version_id,
         child_kind,
         search_text,
         (1 - (embedding <=> $1::vector)) AS cosine_sim
       FROM child_chunks
       WHERE is_active = TRUE ${scopeFilter}
       ORDER BY embedding <=> $1::vector ASC
       LIMIT $2`,
      denseParams
    );

    const denseHits: HybridCandidate[] = denseRows.map((r, idx) => ({
      child_id: r.child_id,
      parent_chunk_id: r.parent_chunk_id,
      document_id: r.document_id,
      version_id: r.version_id,
      child_kind: r.child_kind,
      search_text: r.search_text,
      rank: idx + 1,
      score: Number(r.cosine_sim),
    }));

    const trimmedQuery = queryText.trim();
    if (!trimmedQuery) {
      return { denseHits, sparseHits: [] };
    }

    const sparseParams: unknown[] = hasScope
      ? [trimmedQuery, limit, scopeDocIds]
      : [trimmedQuery, limit];

    const sparseRows = await this.query<{
      child_id: string;
      parent_chunk_id: string;
      document_id: string;
      version_id: string;
      child_kind: ChildKind;
      search_text: string;
      fts_rank: number;
    }>(
      client,
      `SELECT
         id AS child_id,
         parent_chunk_id,
         document_id,
         version_id,
         child_kind,
         search_text,
         ts_rank_cd(fts_vector, websearch_to_tsquery('english', $1)) AS fts_rank
       FROM child_chunks
       WHERE is_active = TRUE
         ${scopeFilter}
         AND (
           fts_vector @@ websearch_to_tsquery('english', $1)
           OR fts_vector @@ websearch_to_tsquery('simple', $1)
         )
       ORDER BY fts_rank DESC
       LIMIT $2`,
      sparseParams
    );

    const sparseHits: HybridCandidate[] = sparseRows.map((r, idx) => ({
      child_id: r.child_id,
      parent_chunk_id: r.parent_chunk_id,
      document_id: r.document_id,
      version_id: r.version_id,
      child_kind: r.child_kind,
      search_text: r.search_text,
      rank: idx + 1,
      score: Number(r.fts_rank),
    }));

    return { denseHits, sparseHits };
  }

  async fetchParentsWithMeta(
    client: PoolClient,
    parentIds: string[]
  ): Promise<ParentChunkWithMeta[]> {
    if (parentIds.length === 0) return [];

    return this.query<ParentChunkWithMeta>(
      client,
      `SELECT
         pc.id,
         pc.document_id,
         pc.version_id,
         d.title AS document_title,
         dv.version_number,
         pc.chunk_ordinal,
         pc.chunk_type,
         pc.page_start,
         pc.page_end,
         pc.section_path,
         pc.char_start,
         pc.char_end,
         pc.verbatim_text,
         pc.injection_risk_flag,
         pc.safety_notes_json,
         pc.token_count
       FROM parent_chunks pc
       JOIN document_versions dv ON dv.id = pc.version_id
       JOIN documents d ON d.id = pc.document_id
       WHERE pc.id = ANY($1::uuid[])
         AND dv.is_active = TRUE`,
      [parentIds]
    );
  }

  async fetchActiveDocumentOverviews(
    client: PoolClient,
    scopeDocIds?: string[]
  ): Promise<ActiveDocumentOverview[]> {
    const hasScope = Boolean(scopeDocIds && scopeDocIds.length > 0);
    const scopeClause = hasScope ? 'AND d.id = ANY($1::uuid[])' : '';
    const params = hasScope ? [scopeDocIds] : [];

    return this.query<ActiveDocumentOverview>(
      client,
      `SELECT
         d.id AS document_id,
         d.title,
         dv.version_number,
         dv.overview_json AS overview
       FROM documents d
       JOIN document_versions dv ON dv.document_id = d.id
       WHERE dv.is_active = TRUE AND dv.status = 'ready' ${scopeClause}
       ORDER BY d.updated_at DESC`,
      params
    );
  }

  async countReadyDocuments(
    client: PoolClient,
    scopeDocIds?: string[]
  ): Promise<number> {
    const hasScope = Boolean(scopeDocIds && scopeDocIds.length > 0);
    const scopeClause = hasScope ? 'AND document_id = ANY($1::uuid[])' : '';
    const params = hasScope ? [scopeDocIds] : [];

    const row = await this.queryOne<{ cnt: string }>(
      client,
      `SELECT COUNT(*)::text AS cnt
       FROM document_versions
       WHERE is_active = TRUE AND status = 'ready' ${scopeClause}`,
      params
    );
    return Number(row?.cnt ?? 0);
  }
}
