import fs from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';

export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export async function runMigrations(
  migratorUrl: string,
  appDbUser: string,
  appDbPassword: string,
  migrationsDir?: string
): Promise<void> {
  const pool = new Pool({ connectionString: migratorUrl });
  const dir = migrationsDir ?? path.resolve(process.cwd(), 'migrations');

  try {
    const client = await pool.connect();
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          filename TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      const files = (await fs.readdir(dir))
        .filter((f) => f.endsWith('.sql'))
        .sort();

      for (const file of files) {
        const existing = await client.query<{ filename: string }>(
          'SELECT filename FROM schema_migrations WHERE filename = $1',
          [file]
        );
        if (existing.rows.length > 0) {
          continue;
        }

        const sql = await fs.readFile(path.join(dir, file), 'utf-8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query(
            'INSERT INTO schema_migrations (filename) VALUES ($1)',
            [file]
          );
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }

      // Ensure app_user password matches APP_DB_PASSWORD from env
      const escapedUser = appDbUser.replace(/[^a-zA-Z0-9_]/g, '');
      const escapedPass = appDbPassword.replace(/'/g, "''");
      await client.query(
        `ALTER ROLE ${escapedUser} WITH LOGIN PASSWORD '${escapedPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;`
      );

      // Verify pgvector >= 0.8.0
      const extRes = await client.query<{ extversion: string }>(
        "SELECT extversion FROM pg_extension WHERE extname = 'vector'"
      );
      const version = extRes.rows[0]?.extversion;
      if (!version || compareSemver(version, '0.8.0') < 0) {
        throw new Error(
          `pgvector >= 0.8.0 is required for hnsw.iterative_scan; found ${version ?? 'none'}`
        );
      }
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}
