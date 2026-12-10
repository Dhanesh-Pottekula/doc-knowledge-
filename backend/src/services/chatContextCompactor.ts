import type { TenantTransactionManager } from '../db/tenantTx.js';
import type { ILLMProvider } from '../gateways/ai/interfaces.js';
import type { ChatRepository } from '../repositories/chatRepository.js';

const COMPACT_THRESHOLD_TOKENS = 3500;
const HOT_TAIL_MESSAGES = 4;

export class ChatContextCompactor {
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly txManager: TenantTransactionManager,
    private readonly chatRepo: ChatRepository,
    private readonly helperLlm: ILLMProvider
  ) {}

  maybeSchedule(
    userId: string,
    conversationId: string,
    uncompactedTokenEstimate: number
  ): void {
    if (uncompactedTokenEstimate < COMPACT_THRESHOLD_TOKENS) return;
    if (this.inFlight.has(conversationId)) return;

    this.inFlight.add(conversationId);
    void this.compact(userId, conversationId)
      .catch((err) => {
        console.warn(
          `Background compaction failed for ${conversationId}:`,
          err instanceof Error ? err.message : String(err)
        );
      })
      .finally(() => {
        this.inFlight.delete(conversationId);
      });
  }

  private async compact(userId: string, conversationId: string): Promise<void> {
    const slice = await this.txManager.runAsTenant(userId, async (client) => {
      const conv = await this.chatRepo.findConversationById(
        client,
        conversationId
      );
      if (!conv) return null;
      return this.chatRepo.getMessagesForCompaction(
        client,
        conversationId,
        conv.compacted_up_to_message_id,
        HOT_TAIL_MESSAGES
      );
    });

    if (!slice || slice.sliceToCompact.length === 0 || !slice.snapshotEndMessageId) {
      return;
    }

    const transcript = slice.sliceToCompact
      .map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 800)}`)
      .join('\n\n');

    const promptText = slice.previousSummary
      ? `Previous Summary:\n${slice.previousSummary}\n\nNew Turns to Merge:\n${transcript}`
      : `Conversation Turns:\n${transcript}`;

    const res = await this.helperLlm.complete({
      temperature: 0.2,
      maxTokens: 250,
      messages: [
        {
          role: 'system',
          content:
            'Compress the conversation history into a concise, factual <=220-token summary capturing user questions, document titles, and key findings. Do not invent facts.',
        },
        {
          role: 'user',
          content: promptText,
        },
      ],
    });

    const summary = res.content.trim();
    if (!summary) return;

    await this.txManager.runAsTenant(userId, (client) =>
      this.chatRepo.updateCompactedSummary(
        client,
        conversationId,
        summary,
        slice.snapshotEndMessageId!
      )
    );
  }
}
