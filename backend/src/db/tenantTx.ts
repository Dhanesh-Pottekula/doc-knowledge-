import type { Pool, PoolClient } from 'pg';
import { compareSemver } from './migrator.js';

const TENANT_TABLES = [
  'documents',
  'document_versions',
  'parent_chunks',
  'child_chunks',
  'conversations',
  'messages',
  'message_citations',
] as const;

export class TenantTransactionManager {
  constructor(
    private readonly pool: Pool,
    private readonly expectedAppUser: string = 'app_user'
  ) {}

  async verifyRuntimeSecurity(): Promise<void> {
    const client = await this.pool.connect();
    try {
      const roleRes = await client.query<{
        current_user: string;
        rolbypassrls: boolean;
        rolsuper: boolean;
      }>(
        `SELECT current_user, r.rolbypassrls, r.rolsuper
         FROM pg_roles r
         WHERE r.rolname = current_user`
      );
      const roleRow = roleRes.rows[0];
      if (!roleRow || roleRow.current_user !== this.expectedAppUser) {
        throw new Error(
          `Runtime DB role must be '${this.expectedAppUser}', got '${roleRow?.current_user ?? 'unknown'}'`
        );
      }
      if (roleRow.rolbypassrls || roleRow.rolsuper) {
        throw new Error(
          `Runtime DB role '${this.expectedAppUser}' MUST have NOBYPASSRLS and NOSUPERUSER`
        );
      }

      const extRes = await client.query<{ extversion: string }>(
        "SELECT extversion FROM pg_extension WHERE extname = 'vector'"
      );
      const extVersion = extRes.rows[0]?.extversion;
      if (!extVersion || compareSemver(extVersion, '0.8.0') < 0) {
        throw new Error(
          `pgvector >= 0.8.0 is required, got '${extVersion ?? 'none'}'`
        );
      }

      const rlsRes = await client.query<{
        relname: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(
        `SELECT relname, relrowsecurity, relforcerowsecurity
         FROM pg_class
         WHERE relname = ANY($1::text[])
           AND relnamespace = 'public'::regnamespace`,
        [Array.from(TENANT_TABLES)]
      );

      const tableMap = new Map(rlsRes.rows.map((r) => [r.relname, r]));
      for (const tbl of TENANT_TABLES) {
        const info = tableMap.get(tbl);
        if (!info || !info.relrowsecurity || !info.relforcerowsecurity) {
          throw new Error(
            `Table '${tbl}' does not have ENABLE + FORCE ROW LEVEL SECURITY`
          );
        }
      }
    } finally {
      client.release();
    }
  }

  async runAsTenant<T>(
    userId: string,
    fn: (client: PoolClient) => Promise<T>
  ): Promise<T> {
    if (!userId || userId.trim() === '') {
      throw new Error('runAsTenant requires a non-empty userId');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [
        userId,
      ]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async runAuthQuery<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
