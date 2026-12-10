import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import type { AppContainer } from '../config/container.js';
import { createAuthGuard } from './middleware/authGuard.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createUploadMiddleware } from './middleware/uploadGuard.js';
import { AuthController } from './controllers/authController.js';
import { ChatController } from './controllers/chatController.js';
import { DocumentController } from './controllers/documentController.js';
import { HealthController } from './controllers/healthController.js';
import { createAuthRouter } from './routes/authRoutes.js';
import { createChatRouter } from './routes/chatRoutes.js';
import { createDocumentRouter } from './routes/documentRoutes.js';

export function createExpressApp(container: AppContainer): express.Express {
  const app = express();

  app.use(
    cors({
      origin: true,
      credentials: true,
    })
  );
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));

  const authGuard = createAuthGuard(container.authService);
  const uploadMiddleware = createUploadMiddleware(container.env.MAX_UPLOAD_MB);

  const healthController = new HealthController(
    container.txManager,
    container.env.ML_SIDECAR_URL
  );
  const authController = new AuthController(
    container.authService,
    container.env.COOKIE_SECURE
  );
  const documentController = new DocumentController(container.documentService);
  const chatController = new ChatController(
    container.txManager,
    container.chatRepo,
    container.ragOrchestrator
  );

  app.get('/api/v1/health', healthController.check);
  app.use('/api/v1/auth', createAuthRouter(authController, authGuard));
  app.use(
    '/api/v1/documents',
    createDocumentRouter(documentController, authGuard, uploadMiddleware)
  );
  app.use('/api/v1/chats', createChatRouter(chatController, authGuard));

  app.use(errorHandler);
  return app;
}
