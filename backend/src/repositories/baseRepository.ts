import type { PoolClient, QueryResultRow } from 'pg';

export abstract class BaseRepository {
  protected async query<R extends QueryResultRow>(
    client: PoolClient,
    sql: string,
    params: unknown[] = []
  ): Promise<R[]> {
    const res = await client.query<R>(sql, params);
    return res.rows;
  }

  protected async queryOne<R extends QueryResultRow>(
    client: PoolClient,
    sql: string,
    params: unknown[] = []
  ): Promise<R | null> {
    const res = await client.query<R>(sql, params);
    return res.rows[0] ?? null;
  }
}
