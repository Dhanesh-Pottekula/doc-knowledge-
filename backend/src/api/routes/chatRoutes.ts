import { Router } from 'express';
import type { RequestHandler } from 'express';
import {
  createChatSchema,
  sendMessageSchema,
  type ChatController,
} from '../controllers/chatController.js';
import { validateBody } from '../middleware/validateZod.js';

export function createChatRouter(
  controller: ChatController,
  authGuard: RequestHandler
): Router {
  const router = Router();
  router.use(authGuard);
  router.get('/', controller.listConversations);
  router.post('/', validateBody(createChatSchema), controller.createConversation);
  router.get('/:convId/messages', controller.getMessages);
  router.post(
    '/:convId/messages',
    validateBody(sendMessageSchema),
    controller.sendMessageSse
  );
  router.delete('/:convId', controller.deleteConversation);
  return router;
}
