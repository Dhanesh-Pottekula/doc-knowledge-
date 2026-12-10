import { Pool } from 'pg';

export function createAppPool(databaseAppUrl: string): Pool {
  return new Pool({
    connectionString: databaseAppUrl,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });
}
