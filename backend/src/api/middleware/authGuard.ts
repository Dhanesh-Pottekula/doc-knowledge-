import type { NextFunction, Request, Response } from 'express';
import type { AuthService } from '../../services/authService.js';
import { UnauthorizedError } from '../../domain/errors.js';

export const SESSION_COOKIE_NAME = 'vl_session';

export interface AuthenticatedRequest extends Request {
  userId?: string;
  userEmail?: string;
}

export function createAuthGuard(authService: AuthService) {
  return (
    req: AuthenticatedRequest,
    _res: Response,
    next: NextFunction
  ): void => {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const token = cookies?.[SESSION_COOKIE_NAME];
    if (typeof token !== 'string' || token.trim() === '') {
      next(new UnauthorizedError('Authentication required'));
      return;
    }

    try {
      const payload = authService.verifyJwt(token);
      req.userId = payload.sub;
      req.userEmail = payload.email;
      next();
    } catch (err) {
      next(err);
    }
  };
}
