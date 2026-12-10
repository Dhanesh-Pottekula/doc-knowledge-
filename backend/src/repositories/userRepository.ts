import type { PoolClient } from 'pg';
import type { UserEntity } from '../domain/entities.js';
import { BaseRepository } from './baseRepository.js';

export class UserRepository extends BaseRepository {
  async create(
    client: PoolClient,
    email: string,
    passwordHash: string
  ): Promise<UserEntity> {
    const row = await this.queryOne<UserEntity>(
      client,
      `INSERT INTO users (email, password_hash)
       VALUES ($1, $2)
       RETURNING id, email, password_hash, created_at`,
      [email, passwordHash]
    );
    if (!row) {
      throw new Error('Failed to insert user');
    }
    return row;
  }

  async findByEmail(
    client: PoolClient,
    email: string
  ): Promise<UserEntity | null> {
    return this.queryOne<UserEntity>(
      client,
      `SELECT id, email, password_hash, created_at
       FROM users
       WHERE email = $1`,
      [email]
    );
  }

  async findById(
    client: PoolClient,
    id: string
  ): Promise<UserEntity | null> {
    return this.queryOne<UserEntity>(
      client,
      `SELECT id, email, password_hash, created_at
       FROM users
       WHERE id = $1`,
      [id]
    );
  }
}
