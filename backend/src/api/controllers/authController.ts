import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { AuthService } from '../../services/authService.js';
import {
  SESSION_COOKIE_NAME,
  type AuthenticatedRequest,
} from '../middleware/authGuard.js';

export const authCredentialsSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
});

export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly cookieSecure: boolean
  ) {}

  signup = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const { email, password } = req.body as z.infer<
        typeof authCredentialsSchema
      >;
      const result = await this.authService.signup(email, password);
      this.setSessionCookie(res, result.token);
      res.status(201).json({ user: result.user });
    } catch (err) {
      next(err);
    }
  };

  login = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const { email, password } = req.body as z.infer<
        typeof authCredentialsSchema
      >;
      const result = await this.authService.login(email, password);
      this.setSessionCookie(res, result.token);
      res.status(200).json({ user: result.user });
    } catch (err) {
      next(err);
    }
  };

  logout = (_req: Request, res: Response): void => {
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.cookieSecure,
      path: '/',
    });
    res.status(200).json({ ok: true });
  };

  me = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const user = await this.authService.getMe(req.userId!);
      res.status(200).json({ user });
    } catch (err) {
      next(err);
    }
  };

  private setSessionCookie(res: Response, token: string): void {
    res.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.cookieSecure,
      path: '/',
      maxAge: 24 * 60 * 60 * 1000,
    });
  }
}
