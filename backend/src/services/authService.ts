import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import type { TenantTransactionManager } from '../db/tenantTx.js';
import type { UserRepository } from '../repositories/userRepository.js';
import type { AuthResultDTO, AuthUserDTO } from '../domain/dtos.js';
import {
  ConflictError,
  UnauthorizedError,
  ValidationError,
} from '../domain/errors.js';

export interface TokenPayload {
  sub: string;
  email: string;
}

export class AuthService {
  constructor(
    private readonly txManager: TenantTransactionManager,
    private readonly userRepo: UserRepository,
    private readonly jwtSecret: string
  ) {}

  async signup(email: string, password: string): Promise<AuthResultDTO> {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password || password.length < 8) {
      throw new ValidationError(
        'Valid email and password (min 8 chars) are required'
      );
    }

    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
    });

    const user = await this.txManager.runAuthQuery(async (client) => {
      const existing = await this.userRepo.findByEmail(client, cleanEmail);
      if (existing) {
        throw new ConflictError(
          'An account with this email already exists',
          'EMAIL_ALREADY_EXISTS'
        );
      }
      return this.userRepo.create(client, cleanEmail, passwordHash);
    });

    const token = this.signToken({ sub: user.id, email: user.email });
    return {
      user: { id: user.id, email: user.email },
      token,
    };
  }

  async login(email: string, password: string): Promise<AuthResultDTO> {
    const cleanEmail = email.trim().toLowerCase();
    const user = await this.txManager.runAuthQuery((client) =>
      this.userRepo.findByEmail(client, cleanEmail)
    );

    if (!user) {
      throw new UnauthorizedError(
        'Invalid email or password',
        'INVALID_CREDENTIALS'
      );
    }

    const valid = await argon2.verify(user.password_hash, password);
    if (!valid) {
      throw new UnauthorizedError(
        'Invalid email or password',
        'INVALID_CREDENTIALS'
      );
    }

    const token = this.signToken({ sub: user.id, email: user.email });
    return {
      user: { id: user.id, email: user.email },
      token,
    };
  }

  async getMe(userId: string): Promise<AuthUserDTO> {
    const user = await this.txManager.runAuthQuery((client) =>
      this.userRepo.findById(client, userId)
    );
    if (!user) {
      throw new UnauthorizedError('Session user not found', 'UNAUTHORIZED');
    }
    return { id: user.id, email: user.email };
  }

  verifyJwt(token: string): TokenPayload {
    try {
      const decoded = jwt.verify(token, this.jwtSecret, {
        algorithms: ['HS256'],
      });
      if (
        typeof decoded !== 'object' ||
        decoded === null ||
        typeof decoded.sub !== 'string' ||
        typeof (decoded as Record<string, unknown>).email !== 'string'
      ) {
        throw new UnauthorizedError('Invalid token payload');
      }
      return {
        sub: decoded.sub,
        email: (decoded as Record<string, unknown>).email as string,
      };
    } catch (err) {
      if (err instanceof UnauthorizedError) throw err;
      throw new UnauthorizedError('Invalid or expired session token');
    }
  }

  private signToken(payload: TokenPayload): string {
    return jwt.sign(payload, this.jwtSecret, {
      algorithm: 'HS256',
      expiresIn: '24h',
    });
  }
}
