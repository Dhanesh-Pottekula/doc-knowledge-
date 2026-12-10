import type { TenantTransactionManager } from '../db/tenantTx.js';
import type {
  IEmbeddingProvider,
  ILLMProvider,
  IRerankerProvider,
} from '../gateways/ai/interfaces.js';
import type {
  ActiveDocumentOverview,
  ChunkRepository,
  HybridCandidate,
  ParentChunkWithMeta,
} from '../repositories/chunkRepository.js';
import type { ChatRepository, ContextTurn } from '../repositories/chatRepository.js';
import type { PromptSafetyService } from './promptSafetyService.js';
import type { CitationVerifierService } from './citationVerifierService.js';
import type { ChatContextCompactor } from './chatContextCompactor.js';
import type { ChatSseEvent } from '../domain/dtos.js';
import { NotFoundError } from '../domain/errors.js';

export interface FusedCandidate {
  child_id: string;
  parent_chunk_id: string;
  document_id: string;
  search_text: string;
  rrf_score: number;
  cosine_sim: number;
}

const ABSTENTION_DEFAULT_MESSAGE =
  'I could not find reliable evidence in your uploaded documents to answer that question.';

const POST_VERIFY_ABSTENTION_MESSAGE =
  'I could not verify supporting citations in your uploaded documents for that response, so I am abstaining rather than guessing.';

function isBroadSummaryIntent(question: string): boolean {
  return /\b(summarize|summary|overview|what('?s| is) inside|main topics|key takeaways|high[- ]level)\b/i.test(
    question
  );
}

export function fuseReciprocalRank(
  denseHits: HybridCandidate[],
  sparseHits: HybridCandidate[],
  k = 60,
  topN = 20
): FusedCandidate[] {
  const byId = new Map<string, FusedCandidate>();

  for (const d of denseHits) {
    const existing = byId.get(d.child_id);
    const contrib = 1 / (k + d.rank);
    if (existing) {
      existing.rrf_score += contrib;
      existing.cosine_sim = Math.max(existing.cosine_sim, d.score);
    } else {
      byId.set(d.child_id, {
        child_id: d.child_id,
        parent_chunk_id: d.parent_chunk_id,
        document_id: d.document_id,
        search_text: d.search_text,
        rrf_score: contrib,
        cosine_sim: d.score,
      });
    }
  }

  for (const s of sparseHits) {
    const existing = byId.get(s.child_id);
    const contrib = 1 / (k + s.rank);
    if (existing) {
      existing.rrf_score += contrib;
    } else {
      byId.set(s.child_id, {
        child_id: s.child_id,
        parent_chunk_id: s.parent_chunk_id,
        document_id: s.document_id,
        search_text: s.search_text,
        rrf_score: contrib,
        cosine_sim: 0,
      });
    }
  }

  return Array.from(byId.values())
    .sort((a, b) => b.rrf_score - a.rrf_score)
    .slice(0, topN);
}

export class RagOrchestratorService {
  constructor(
    private readonly txManager: TenantTransactionManager,
    private readonly chunkRepo: ChunkRepository,
    private readonly chatRepo: ChatRepository,
    private readonly embeddingProvider: IEmbeddingProvider,
    private readonly rerankerProvider: IRerankerProvider,
    private readonly chatLlm: ILLMProvider,
    private readonly helperLlm: ILLMProvider,
    private readonly safetyService: PromptSafetyService,
    private readonly citationVerifier: CitationVerifierService,
    private readonly compactor: ChatContextCompactor
  ) {}

  async *askStreaming(
    userId: string,
    conversationId: string,
    question: string,
    scopeDocIds?: string[],
    signal?: AbortSignal
  ): AsyncIterable<ChatSseEvent> {
    const tStart = Date.now();
    const trimmedQuestion = question.trim();

    // 1. Verify conv ownership, save user message, load context & ready doc count
    const setup = await this.txManager.runAsTenant(userId, async (client) => {
      const ctx = await this.chatRepo.getConversationContext(
        client,
        conversationId,
        4
      );
      if (!ctx) {
        throw new NotFoundError('Conversation not found');
      }
      await this.chatRepo.saveUserMessage(
        client,
        userId,
        conversationId,
        trimmedQuestion,
        scopeDocIds
      );
      await this.chatRepo.updateConversationTitleIfDefault(
        client,
        conversationId,
        trimmedQuestion
      );
      const readyCount = await this.chunkRepo.countReadyDocuments(
        client,
        scopeDocIds
      );
      return { ctx, readyCount };
    });

    if (setup.readyCount === 0) {
      const noDocsMsg =
        scopeDocIds && scopeDocIds.length > 0
          ? 'None of the selected documents are ready yet. Wait for indexing to finish or upload a document first.'
          : 'Upload a document first to start asking questions.';
      const saved = await this.txManager.runAsTenant(userId, (client) =>
        this.chatRepo.saveAssistantMessageWithCitations(client, {
          userId,
          conversationId,
          content: noDocsMsg,
          isAbstention: true,
          telemetry: { reason: 'no_ready_documents', total_ms: Date.now() - tStart },
          citations: [],
        })
      );
      yield {
        event: 'abstention',
        data: { message_id: saved.message.id, content: noDocsMsg },
      };
      yield {
        event: 'done',
        data: {
          message_id: saved.message.id,
          telemetry: { total_ms: Date.now() - tStart },
        },
      };
      return;
    }

    yield { event: 'status', data: { stage: 'searching' } };

    // 2. Rewrite follow-up into standalone query if history > 0
    let standaloneQuery = trimmedQuestion;
    let queryWasRewritten = false;
    if (setup.ctx.recentTurns.length > 0) {
      standaloneQuery = await this.rewriteQueryIfNeeded(
        trimmedQuestion,
        setup.ctx.recentTurns,
        signal
      );
      queryWasRewritten = standaloneQuery !== trimmedQuestion;
    }

    if (signal?.aborted) return;

    // 3. Embed standalone query (384 dims)
    const queryVec = await this.embeddingProvider.embedQuery(
      standaloneQuery,
      signal
    );

    // 4. Hybrid search inside RLS tx (hnsw.iterative_scan = relaxed_order + FTS)
    const { denseHits, sparseHits } = await this.txManager.runAsTenant(
      userId,
      (client) =>
        this.chunkRepo.hybridSearch(
          client,
          queryVec,
          standaloneQuery,
          scopeDocIds,
          25
        )
    );

    const fused = fuseReciprocalRank(denseHits, sparseHits, 60, 20);

    if (fused.length === 0) {
      const saved = await this.txManager.runAsTenant(userId, (client) =>
        this.chatRepo.saveAssistantMessageWithCitations(client, {
          userId,
          conversationId,
          content: ABSTENTION_DEFAULT_MESSAGE,
          isAbstention: true,
          telemetry: {
            reason: 'zero_hybrid_hits',
            query_was_rewritten: queryWasRewritten,
            total_ms: Date.now() - tStart,
          },
          citations: [],
        })
      );
      yield {
        event: 'abstention',
        data: { message_id: saved.message.id, content: ABSTENTION_DEFAULT_MESSAGE },
      };
      yield {
        event: 'done',
        data: {
          message_id: saved.message.id,
          telemetry: { total_ms: Date.now() - tStart, top_score: 0 },
        },
      };
      return;
    }

    // 5. Cross-Encoder Reranking
    yield { event: 'status', data: { stage: 'reranking' } };
    let rerankFallback = false;
    let rankedList: Array<{
      child: FusedCandidate;
      score: number;
    }> = [];

    try {
      const reranked = await this.rerankerProvider.rerank(
        standaloneQuery,
        fused.map((c) => ({ id: c.child_id, text: c.search_text })),
        20,
        signal
      );
      const fusedById = new Map(fused.map((f) => [f.child_id, f]));
      for (const r of reranked) {
        const c = fusedById.get(r.id);
        if (c) rankedList.push({ child: c, score: r.score });
      }
    } catch {
      rerankFallback = true;
      rankedList = fused.map((c) => ({
        child: c,
        score: c.cosine_sim > 0 ? c.cosine_sim : 0.25,
      }));
    }

    const topScore = rankedList[0]?.score ?? 0;
    const abstentionFloor = rerankFallback ? 0.35 : this.rerankerProvider.hardFloor;

    // 6. Pre-LLM Abstention Gate
    if (rankedList.length === 0 || topScore < abstentionFloor) {
      const saved = await this.txManager.runAsTenant(userId, (client) =>
        this.chatRepo.saveAssistantMessageWithCitations(client, {
          userId,
          conversationId,
          content: ABSTENTION_DEFAULT_MESSAGE,
          isAbstention: true,
          telemetry: {
            reason: 'below_rerank_floor',
            top_score: topScore,
            floor: abstentionFloor,
            reranker_fallback: rerankFallback,
            total_ms: Date.now() - tStart,
          },
          citations: [],
        })
      );
      yield {
        event: 'abstention',
        data: { message_id: saved.message.id, content: ABSTENTION_DEFAULT_MESSAGE },
      };
      yield {
        event: 'done',
        data: {
          message_id: saved.message.id,
          telemetry: { total_ms: Date.now() - tStart, top_score: topScore },
        },
      };
      return;
    }

    // 7. Parent Expansion with Multi-Doc Diversity Floor (up to 6 parents <= 4,500 tokens)
    const parentScores = new Map<string, { score: number; docId: string }>();
    for (const item of rankedList) {
      const pid = item.child.parent_chunk_id;
      const existing = parentScores.get(pid);
      if (!existing || item.score > existing.score) {
        parentScores.set(pid, { score: item.score, docId: item.child.document_id });
      }
    }

    const sortedParentIds = Array.from(parentScores.entries())
      .sort((a, b) => b[1].score - a[1].score)
      .map(([pid]) => pid);

    const { parentsMeta, overviews } = await this.txManager.runAsTenant(
      userId,
      async (client) => {
        const fetched = await this.chunkRepo.fetchParentsWithMeta(
          client,
          sortedParentIds.slice(0, 14)
        );
        let ovs: ActiveDocumentOverview[] | undefined;
        if (isBroadSummaryIntent(trimmedQuestion)) {
          ovs = await this.chunkRepo.fetchActiveDocumentOverviews(
            client,
            scopeDocIds
          );
        }
        return { parentsMeta: fetched, overviews: ovs };
      }
    );

    const selectedParents = this.selectParentsWithDiversity(
      parentsMeta,
      parentScores,
      6,
      4500
    );

    const handleMap = new Map<string, ParentChunkWithMeta>();
    selectedParents.forEach((p, idx) => {
      handleMap.set(`S${idx + 1}`, p);
    });

    // 8. Build 3-Block Sandboxed Prompt & Stream from Groq
    yield { event: 'status', data: { stage: 'generating' } };
    const llmRequest = this.safetyService.buildSandboxedPrompt({
      compactedSummary: setup.ctx.compactedSummary,
      recentTurns: setup.ctx.recentTurns,
      parents: selectedParents,
      handleMap,
      question: trimmedQuestion,
      overviews,
    });

    // 9. Stream with 20-char sliding tail buffer to hide <citations_json>
    let rawAnswer = '';
    let tailBuffer = '';
    let capturingCitations = false;
    const TAIL_SIZE = 20;

    for await (const chunk of this.chatLlm.stream(llmRequest, signal)) {
      if (signal?.aborted) return;
      rawAnswer += chunk.delta;

      if (capturingCitations) continue;

      tailBuffer += chunk.delta;
      const tagIdx = tailBuffer.indexOf('<citations_json>');
      if (tagIdx !== -1) {
        const beforeTag = tailBuffer.slice(0, tagIdx);
        if (beforeTag.length > 0) {
          yield {
            event: 'token',
            data: { delta: this.safetyService.stripEgressVectors(beforeTag) },
          };
        }
        tailBuffer = '';
        capturingCitations = true;
        continue;
      }

      if (tailBuffer.length > TAIL_SIZE) {
        const emitPart = tailBuffer.slice(0, tailBuffer.length - TAIL_SIZE);
        tailBuffer = tailBuffer.slice(tailBuffer.length - TAIL_SIZE);
        yield {
          event: 'token',
          data: { delta: this.safetyService.stripEgressVectors(emitPart) },
        };
      }
    }

    if (!capturingCitations && tailBuffer.length > 0) {
      yield {
        event: 'token',
        data: { delta: this.safetyService.stripEgressVectors(tailBuffer) },
      };
    }

    if (signal?.aborted) return;

    // 10. Verify Citations & Apply Post-LLM Gate
    const verified = this.citationVerifier.extractAndVerify(rawAnswer, handleMap);
    const totalMs = Date.now() - tStart;

    if (verified.verificationFailed) {
      const saved = await this.txManager.runAsTenant(userId, (client) =>
        this.chatRepo.saveAssistantMessageWithCitations(client, {
          userId,
          conversationId,
          content: POST_VERIFY_ABSTENTION_MESSAGE,
          isAbstention: true,
          telemetry: {
            reason: 'post_llm_verification_failed',
            top_score: topScore,
            total_ms: totalMs,
          },
          citations: [],
        })
      );
      yield {
        event: 'replace_with_abstention',
        data: {
          message_id: saved.message.id,
          content: POST_VERIFY_ABSTENTION_MESSAGE,
        },
      };
      yield {
        event: 'done',
        data: {
          message_id: saved.message.id,
          telemetry: { total_ms: totalMs, top_score: topScore },
        },
      };
      return;
    }

    const persisted = await this.txManager.runAsTenant(userId, (client) =>
      this.chatRepo.saveAssistantMessageWithCitations(client, {
        userId,
        conversationId,
        content: verified.finalContent,
        isAbstention: verified.isSelfAbstention,
        telemetry: {
          top_score: topScore,
          query_was_rewritten: queryWasRewritten,
          reranker_fallback: rerankFallback,
          parents_used: selectedParents.length,
          total_ms: totalMs,
        },
        citations: verified.citations,
      })
    );

    if (verified.isSelfAbstention && persisted.savedCitations.length === 0) {
      yield {
        event: 'abstention',
        data: {
          message_id: persisted.message.id,
          content: verified.finalContent,
        },
      };
    } else {
      yield {
        event: 'verified_citations',
        data: {
          message_id: persisted.message.id,
          final_content: verified.finalContent,
          citations: persisted.savedCitations,
        },
      };
    }

    yield {
      event: 'done',
      data: {
        message_id: persisted.message.id,
        telemetry: { total_ms: totalMs, top_score: topScore },
      },
    };

    // 11. Trigger async background compaction if needed (0ms live delay)
    this.compactor.maybeSchedule(
      userId,
      conversationId,
      setup.ctx.uncompactedTokenEstimate
    );
  }

  private selectParentsWithDiversity(
    parentsMeta: ParentChunkWithMeta[],
    parentScores: Map<string, { score: number; docId: string }>,
    maxParents: number,
    maxTokens: number
  ): ParentChunkWithMeta[] {
    const sorted = [...parentsMeta].sort((a, b) => {
      const sa = parentScores.get(a.id)?.score ?? 0;
      const sb = parentScores.get(b.id)?.score ?? 0;
      return sb - sa;
    });

    const distinctDocs = new Set(sorted.map((p) => p.document_id));
    const selected: ParentChunkWithMeta[] = [];
    const selectedIds = new Set<string>();
    let totalTokens = 0;

    // Multi-doc diversity floor: ensure up to 2 parents per matched doc when comparing multiple docs
    if (distinctDocs.size > 1) {
      const perDocCount = new Map<string, number>();
      for (const p of sorted) {
        if (selected.length >= maxParents) break;
        const cnt = perDocCount.get(p.document_id) ?? 0;
        if (cnt >= 2) continue;
        if (totalTokens + p.token_count > maxTokens && selected.length > 0) continue;
        selected.push(p);
        selectedIds.add(p.id);
        perDocCount.set(p.document_id, cnt + 1);
        totalTokens += p.token_count;
      }
    }

    for (const p of sorted) {
      if (selected.length >= maxParents) break;
      if (selectedIds.has(p.id)) continue;
      if (totalTokens + p.token_count > maxTokens && selected.length > 0) continue;
      selected.push(p);
      selectedIds.add(p.id);
      totalTokens += p.token_count;
    }

    return selected;
  }

  private async rewriteQueryIfNeeded(
    question: string,
    recentTurns: ContextTurn[],
    signal?: AbortSignal
  ): Promise<string> {
    try {
      const historySnippet = recentTurns
        .slice(-4)
        .map((t) => `${t.role}: ${t.content.slice(0, 240)}`)
        .join('\n');

      const res = await this.helperLlm.complete(
        {
          temperature: 0.1,
          maxTokens: 60,
          messages: [
            {
              role: 'system',
              content:
                'Rewrite the follow-up user question into a self-contained standalone search query using the recent conversation context. Return ONLY the rewritten query text, nothing else.',
            },
            {
              role: 'user',
              content: `Recent context:\n${historySnippet}\n\nFollow-up question: ${question}`,
            },
          ],
        },
        signal
      );

      const rewritten = res.content.trim().replace(/^["']|["']$/g, '');
      return rewritten.length >= 4 && rewritten.length <= 300
        ? rewritten
        : question;
    } catch {
      return question;
    }
  }
}
