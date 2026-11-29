import pg from 'pg';

export interface QueryResult<T = Record<string, unknown>> {
  readonly rows: readonly T[];
  readonly rowCount: number | null;
}

export interface QueryExecutor {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<T>>;
}

export interface TransactionalClient extends QueryExecutor {
  release(): void;
}

export interface TransactionalPool extends QueryExecutor {
  connect(): Promise<TransactionalClient>;
}

export function createPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({
    connectionString: databaseUrl,
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}
