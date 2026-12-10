import { Router } from 'express';
import type { RequestHandler } from 'express';
import {
  authCredentialsSchema,
  type AuthController,
} from '../controllers/authController.js';
import { validateBody } from '../middleware/validateZod.js';

export function createAuthRouter(
  controller: AuthController,
  authGuard: RequestHandler
): Router {
  const router = Router();
  router.post('/signup', validateBody(authCredentialsSchema), controller.signup);
  router.post('/login', validateBody(authCredentialsSchema), controller.login);
  router.post('/logout', controller.logout);
  router.get('/me', authGuard, controller.me);
  return router;
}
