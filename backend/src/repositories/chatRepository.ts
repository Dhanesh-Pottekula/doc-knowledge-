import type { PoolClient } from 'pg';
import type {
  ChunkType,
  ConversationEntity,
  MessageEntity,
  MessageRole,
} from '../domain/entities.js';
import type {
  ChatMessageDTO,
  ConversationDTO,
  VerifiedCitationDTO,
} from '../domain/dtos.js';
import { BaseRepository } from './baseRepository.js';

export interface ContextTurn {
  id: string;
  role: MessageRole;
  content: string;
  hasOutdatedCitation: boolean;
  created_at: Date;
}

export interface ConversationContext {
  conversation: ConversationEntity;
  compactedSummary: string | null;
  recentTurns: ContextTurn[];
  uncompactedTokenEstimate: number;
}

export interface CitationInsertInput {
  citation_index: number;
  handle: string;
  document_id: string;
  version_id: string;
  parent_chunk_id: string;
  document_title: string;
  version_number: number;
  page_start: number;
  section_path: string;
  chunk_type: ChunkType;
  quoted_span: string;
  highlight_start: number | null;
  highlight_end: number | null;
  excerpt_snapshot: string;
}

interface CitationJoinRow {
  id: string;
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
  version_is_active: boolean | null;
}

export class ChatRepository extends BaseRepository {
  async createConversation(
    client: PoolClient,
    userId: string,
    title = 'New Chat'
  ): Promise<ConversationDTO> {
    const row = await this.queryOne<ConversationEntity>(
      client,
      `INSERT INTO conversations (user_id, title)
       VALUES ($1, $2)
       RETURNING *`,
      [userId, title]
    );
    if (!row) throw new Error('Failed to create conversation');
    return {
      id: row.id,
      title: row.title,
      created_at: row.created_at.toISOString(),
      updated_at: row.updated_at.toISOString(),
    };
  }

  async listConversations(client: PoolClient): Promise<ConversationDTO[]> {
    const rows = await this.query<ConversationEntity>(
      client,
      `SELECT * FROM conversations ORDER BY updated_at DESC`
    );
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      created_at: r.created_at.toISOString(),
      updated_at: r.updated_at.toISOString(),
    }));
  }

  async findConversationById(
    client: PoolClient,
    convId: string
  ): Promise<ConversationEntity | null> {
    return this.queryOne<ConversationEntity>(
      client,
      `SELECT * FROM conversations WHERE id = $1`,
      [convId]
    );
  }

  async updateConversationTitleIfDefault(
    client: PoolClient,
    convId: string,
    newTitle: string
  ): Promise<void> {
    await client.query(
      `UPDATE conversations
       SET title = $2, updated_at = NOW()
       WHERE id = $1 AND title = 'New Chat'`,
      [convId, newTitle.slice(0, 80)]
    );
  }

  async deleteConversation(
    client: PoolClient,
    convId: string
  ): Promise<boolean> {
    const row = await this.queryOne<{ id: string }>(
      client,
      `DELETE FROM conversations WHERE id = $1 RETURNING id`,
      [convId]
    );
    return row !== null;
  }

  async getMessagesWithCitations(
    client: PoolClient,
    convId: string
  ): Promise<ChatMessageDTO[]> {
    const messages = await this.query<MessageEntity>(
      client,
      `SELECT * FROM messages
       WHERE conversation_id = $1
       ORDER BY created_at ASC`,
      [convId]
    );

    if (messages.length === 0) return [];

    const msgIds = messages.map((m) => m.id);
    const citationRows = await this.query<CitationJoinRow>(
      client,
      `SELECT
         mc.id,
         mc.message_id,
         mc.document_id,
         mc.version_id,
         mc.parent_chunk_id,
         mc.citation_index,
         mc.handle,
         mc.document_title,
         mc.version_number,
         mc.page_start,
         mc.section_path,
         mc.chunk_type,
         mc.quoted_span,
         mc.highlight_start,
         mc.highlight_end,
         mc.excerpt_snapshot,
         mc.is_source_deleted,
         dv.is_active AS version_is_active
       FROM message_citations mc
       LEFT JOIN document_versions dv ON dv.id = mc.version_id
       WHERE mc.message_id = ANY($1::uuid[])
       ORDER BY mc.citation_index ASC`,
      [msgIds]
    );

    const byMessage = new Map<string, VerifiedCitationDTO[]>();
    for (const c of citationRows) {
      const list = byMessage.get(c.message_id) ?? [];
      const isSuperseded =
        !c.is_source_deleted && c.version_is_active === false;
      const pdfDeepLink =
        !c.is_source_deleted && c.document_id && c.version_id
          ? `/api/v1/documents/${c.document_id}/versions/${c.version_id}/file#page=${c.page_start}`
          : null;

      list.push({
        id: c.id,
        citation_index: c.citation_index,
        handle: c.handle,
        document_id: c.document_id,
        version_id: c.version_id,
        parent_chunk_id: c.parent_chunk_id,
        document_title: c.document_title,
        version_number: c.version_number,
        page_start: c.page_start,
        section_path: c.section_path,
        chunk_type: c.chunk_type,
        quoted_span: c.quoted_span,
        highlight_start: c.highlight_start,
        highlight_end: c.highlight_end,
        excerpt_snapshot: c.excerpt_snapshot,
        pdf_deep_link: pdfDeepLink,
        is_source_deleted: c.is_source_deleted,
        is_version_superseded: isSuperseded,
      });
      byMessage.set(c.message_id, list);
    }

    return messages.map((m) => ({
      id: m.id,
      conversation_id: m.conversation_id,
      role: m.role,
      content: m.content,
      is_abstention: m.is_abstention,
      citations: byMessage.get(m.id) ?? [],
      created_at: m.created_at.toISOString(),
    }));
  }

  async getConversationContext(
    client: PoolClient,
    convId: string,
    tailLimit = 4
  ): Promise<ConversationContext | null> {
    const conv = await this.findConversationById(client, convId);
    if (!conv) return null;

    const rows = await this.query<{
      id: string;
      role: MessageRole;
      content: string;
      created_at: Date;
      has_outdated_citation: boolean;
    }>(
      client,
      `SELECT
         m.id,
         m.role,
         m.content,
         m.created_at,
         EXISTS (
           SELECT 1
           FROM message_citations mc
           LEFT JOIN document_versions dv ON dv.id = mc.version_id
           WHERE mc.message_id = m.id
             AND (mc.is_source_deleted = TRUE OR dv.is_active IS FALSE OR dv.id IS NULL)
         ) AS has_outdated_citation
       FROM messages m
       WHERE m.conversation_id = $1
       ORDER BY m.created_at DESC
       LIMIT $2`,
      [convId, tailLimit]
    );

    const recentTurns: ContextTurn[] = rows
      .reverse()
      .map((r) => ({
        id: r.id,
        role: r.role,
        content: r.content,
        hasOutdatedCitation: r.has_outdated_citation,
        created_at: r.created_at,
      }));

    // Estimate uncompacted tokens for background compactor decision
    const uncompactedRes = await this.queryOne<{ total_chars: string }>(
      client,
      `SELECT COALESCE(SUM(char_length(content)), 0)::text AS total_chars
       FROM messages
       WHERE conversation_id = $1
         AND (
           $2::uuid IS NULL
           OR created_at > (SELECT created_at FROM messages WHERE id = $2::uuid)
         )`,
      [convId, conv.compacted_up_to_message_id]
    );
    const totalChars = Number(uncompactedRes?.total_chars ?? 0);

    return {
      conversation: conv,
      compactedSummary: conv.compacted_summary,
      recentTurns,
      uncompactedTokenEstimate: Math.ceil(totalChars / 4),
    };
  }

  async saveUserMessage(
    client: PoolClient,
    userId: string,
    convId: string,
    content: string,
    scopedDocIds?: string[]
  ): Promise<MessageEntity> {
    const row = await this.queryOne<MessageEntity>(
      client,
      `INSERT INTO messages (user_id, conversation_id, role, content, scoped_document_ids_json)
       VALUES ($1, $2, 'user', $3, $4::jsonb)
       RETURNING *`,
      [
        userId,
        convId,
        content,
        scopedDocIds && scopedDocIds.length > 0
          ? JSON.stringify(scopedDocIds)
          : null,
      ]
    );
    if (!row) throw new Error('Failed to save user message');

    await client.query(
      `UPDATE conversations SET updated_at = NOW() WHERE id = $1`,
      [convId]
    );
    return row;
  }

  async saveAssistantMessageWithCitations(
    client: PoolClient,
    input: {
      userId: string;
      conversationId: string;
      content: string;
      isAbstention: boolean;
      telemetry: Record<string, unknown>;
      citations: CitationInsertInput[];
    }
  ): Promise<{ message: MessageEntity; savedCitations: VerifiedCitationDTO[] }> {
    const message = await this.queryOne<MessageEntity>(
      client,
      `INSERT INTO messages (
         user_id, conversation_id, role, content, is_abstention, retrieval_telemetry_json
       )
       VALUES ($1, $2, 'assistant', $3, $4, $5::jsonb)
       RETURNING *`,
      [
        input.userId,
        input.conversationId,
        input.content,
        input.isAbstention,
        JSON.stringify(input.telemetry),
      ]
    );
    if (!message) throw new Error('Failed to save assistant message');

    const savedCitations: VerifiedCitationDTO[] = [];

    if (input.citations.length > 0) {
      // Re-verify cited version_ids still exist & are active under RLS (defeats mid-stream delete/swap races)
      const verIds = Array.from(new Set(input.citations.map((c) => c.version_id)));
      const aliveRes = await this.query<{ id: string }>(
        client,
        `SELECT id FROM document_versions WHERE id = ANY($1::uuid[]) AND is_active = TRUE`,
        [verIds]
      );
      const aliveSet = new Set(aliveRes.map((r) => r.id));

      for (const c of input.citations) {
        const isAlive = aliveSet.has(c.version_id);
        const inserted = await this.queryOne<{ id: string }>(
          client,
          `INSERT INTO message_citations (
             user_id, message_id, document_id, version_id, parent_chunk_id,
             citation_index, handle, document_title, version_number, page_start,
             section_path, chunk_type, quoted_span, highlight_start, highlight_end,
             excerpt_snapshot, is_source_deleted
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
           RETURNING id`,
          [
            input.userId,
            message.id,
            isAlive ? c.document_id : null,
            isAlive ? c.version_id : null,
            isAlive ? c.parent_chunk_id : null,
            c.citation_index,
            c.handle,
            c.document_title,
            c.version_number,
            c.page_start,
            c.section_path,
            c.chunk_type,
            isAlive ? c.quoted_span : null,
            isAlive ? c.highlight_start : null,
            isAlive ? c.highlight_end : null,
            isAlive ? c.excerpt_snapshot : null,
            !isAlive,
          ]
        );

        savedCitations.push({
          id: inserted?.id,
          citation_index: c.citation_index,
          handle: c.handle,
          document_id: isAlive ? c.document_id : null,
          version_id: isAlive ? c.version_id : null,
          parent_chunk_id: isAlive ? c.parent_chunk_id : null,
          document_title: c.document_title,
          version_number: c.version_number,
          page_start: c.page_start,
          section_path: c.section_path,
          chunk_type: c.chunk_type,
          quoted_span: isAlive ? c.quoted_span : null,
          highlight_start: isAlive ? c.highlight_start : null,
          highlight_end: isAlive ? c.highlight_end : null,
          excerpt_snapshot: isAlive ? c.excerpt_snapshot : null,
          pdf_deep_link: isAlive
            ? `/api/v1/documents/${c.document_id}/versions/${c.version_id}/file#page=${c.page_start}`
            : null,
          is_source_deleted: !isAlive,
        });
      }
    }

    await client.query(
      `UPDATE conversations SET updated_at = NOW() WHERE id = $1`,
      [input.conversationId]
    );

    return { message, savedCitations };
  }

  async scrubDeletedDocumentCitations(
    client: PoolClient,
    documentId: string
  ): Promise<number> {
    // Clear compacted_summary on any conversation that cited this deleted document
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

    const res = await client.query(
      `UPDATE message_citations
       SET document_id = NULL,
           version_id = NULL,
           parent_chunk_id = NULL,
           quoted_span = NULL,
           highlight_start = NULL,
           highlight_end = NULL,
           excerpt_snapshot = NULL,
           is_source_deleted = TRUE
       WHERE document_id = $1`,
      [documentId]
    );
    return res.rowCount ?? 0;
  }

  async getMessagesForCompaction(
    client: PoolClient,
    convId: string,
    afterMessageId: string | null,
    hotTailCount = 4
  ): Promise<{
    previousSummary: string | null;
    sliceToCompact: Array<{ id: string; role: MessageRole; content: string }>;
    snapshotEndMessageId: string | null;
  }> {
    const conv = await this.findConversationById(client, convId);
    if (!conv) {
      return {
        previousSummary: null,
        sliceToCompact: [],
        snapshotEndMessageId: null,
      };
    }

    const allUncompacted = await this.query<{
      id: string;
      role: MessageRole;
      content: string;
    }>(
      client,
      `SELECT id, role, content
       FROM messages
       WHERE conversation_id = $1
         AND (
           $2::uuid IS NULL
           OR created_at > (SELECT created_at FROM messages WHERE id = $2::uuid)
         )
       ORDER BY created_at ASC`,
      [convId, afterMessageId]
    );

    if (allUncompacted.length <= hotTailCount) {
      return {
        previousSummary: conv.compacted_summary,
        sliceToCompact: [],
        snapshotEndMessageId: null,
      };
    }

    const sliceToCompact = allUncompacted.slice(
      0,
      allUncompacted.length - hotTailCount
    );
    const lastMsg = sliceToCompact[sliceToCompact.length - 1];

    return {
      previousSummary: conv.compacted_summary,
      sliceToCompact,
      snapshotEndMessageId: lastMsg ? lastMsg.id : null,
    };
  }

  async updateCompactedSummary(
    client: PoolClient,
    convId: string,
    summary: string,
    upToMessageId: string
  ): Promise<void> {
    await client.query(
      `UPDATE conversations
       SET compacted_summary = $2,
           compacted_up_to_message_id = $3
       WHERE id = $1`,
      [convId, summary, upToMessageId]
    );
  }
}
