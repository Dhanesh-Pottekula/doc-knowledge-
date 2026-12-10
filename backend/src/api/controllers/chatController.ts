import type { NextFunction, Response } from 'express';
import { z } from 'zod';
import type { TenantTransactionManager } from '../../db/tenantTx.js';
import type { ChatRepository } from '../../repositories/chatRepository.js';
import type { RagOrchestratorService } from '../../services/ragOrchestratorService.js';
import type { AuthenticatedRequest } from '../middleware/authGuard.js';
import { NotFoundError, ValidationError } from '../../domain/errors.js';

const uuidSchema = z.string().uuid();

export const createChatSchema = z.object({
  title: z.string().min(1).max(120).optional(),
});

export const sendMessageSchema = z.object({
  content: z.string().min(1, 'Message content cannot be empty').max(4000),
  document_ids: z.array(z.string().uuid()).optional(),
});

export class ChatController {
  constructor(
    private readonly txManager: TenantTransactionManager,
    private readonly chatRepo: ChatRepository,
    private readonly ragOrchestrator: RagOrchestratorService
  ) {}

  listConversations = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const conversations = await this.txManager.runAsTenant(
        req.userId!,
        (client) => this.chatRepo.listConversations(client)
      );
      res.status(200).json({ conversations });
    } catch (err) {
      next(err);
    }
  };

  createConversation = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const body = req.body as z.infer<typeof createChatSchema>;
      const conv = await this.txManager.runAsTenant(req.userId!, (client) =>
        this.chatRepo.createConversation(
          client,
          req.userId!,
          body.title ?? 'New Chat'
        )
      );
      res.status(201).json({ conversation: conv });
    } catch (err) {
      next(err);
    }
  };

  getMessages = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const convId = uuidSchema.safeParse(req.params.convId);
      if (!convId.success) throw new ValidationError('Invalid conversation ID');

      const messages = await this.txManager.runAsTenant(
        req.userId!,
        async (client) => {
          const conv = await this.chatRepo.findConversationById(
            client,
            convId.data
          );
          if (!conv) throw new NotFoundError('Conversation not found');
          return this.chatRepo.getMessagesWithCitations(client, convId.data);
        }
      );
      res.status(200).json({ messages });
    } catch (err) {
      next(err);
    }
  };

  deleteConversation = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const convId = uuidSchema.safeParse(req.params.convId);
      if (!convId.success) throw new ValidationError('Invalid conversation ID');

      const deleted = await this.txManager.runAsTenant(req.userId!, (client) =>
        this.chatRepo.deleteConversation(client, convId.data)
      );
      if (!deleted) throw new NotFoundError('Conversation not found');
      res.status(200).json({ deleted: true });
    } catch (err) {
      next(err);
    }
  };

  sendMessageSse = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    const convId = uuidSchema.safeParse(req.params.convId);
    if (!convId.success) {
      next(new ValidationError('Invalid conversation ID'));
      return;
    }

    const body = req.body as z.infer<typeof sendMessageSchema>;
    const ac = new AbortController();

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    res.on('close', () => {
      if (!res.writableEnded) {
        ac.abort();
      }
    });

    try {
      const stream = this.ragOrchestrator.askStreaming(
        req.userId!,
        convId.data,
        body.content,
        body.document_ids,
        ac.signal
      );

      for await (const evt of stream) {
        if (ac.signal.aborted) break;
        res.write(`event: ${evt.event}\ndata: ${JSON.stringify(evt.data)}\n\n`);
      }
      if (!ac.signal.aborted) {
        res.end();
      }
    } catch (err) {
      if (ac.signal.aborted) return;
      const code =
        err instanceof NotFoundError ? 'NOT_FOUND' : 'LLM_UNAVAILABLE';
      const message =
        err instanceof Error ? err.message : 'Streaming failed';
      res.write(
        `event: error\ndata: ${JSON.stringify({ code, message })}\n\n`
      );
      res.end();
    }
  };
}
