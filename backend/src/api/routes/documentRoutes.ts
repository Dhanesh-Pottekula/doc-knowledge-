import { Router } from 'express';
import type { RequestHandler } from 'express';
import type { DocumentController } from '../controllers/documentController.js';

export function createDocumentRouter(
  controller: DocumentController,
  authGuard: RequestHandler,
  uploadMiddleware: RequestHandler
): Router {
  const router = Router();
  router.use(authGuard);
  router.get('/', controller.list);
  router.post('/upload', uploadMiddleware, controller.upload);
  router.get('/:docId/versions', controller.versions);
  router.get('/:docId/versions/:verId/file', controller.streamFile);
  router.delete('/:docId', controller.delete);
  return router;
}
