import { describe, expect, it, vi } from 'vitest';
import { loadMigrations, runMigrations } from '../src/migrate.js';
import type { QueryExecutor, QueryResult, TransactionalPool } from '../src/client.js';

describe('loadMigrations', () => {
  it('loads 001_initial_schema.sql containing all required tables, constraints, and FTS index', async () => {
    const migrations = await loadMigrations();
    expect(migrations.length).toBeGreaterThanOrEqual(1);

    const initial = migrations[0];
    expect(initial?.name).toBe('001_initial_schema.sql');

    const sql = initial?.sql ?? '';
    for (const table of [
      'users',
      'crawls',
      'raw_pages',
      'documents',
      'document_versions',
      'page_links',
      'dlq_jobs',
    ]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    expect(sql).toContain('tsvector');
    expect(sql).toContain('USING GIN (search_vector)');

    const resolvedMigration = migrations.find((m) => m.name === '002_dlq_resolved_status.sql');
    expect(resolvedMigration?.sql).toContain("'resolved'");
    expect(resolvedMigration?.sql).toContain('resolved_at');

    const cancelledMigration = migrations.find((m) => m.name === '003_crawl_cancelled_status.sql');
    expect(cancelledMigration?.sql).toContain("'cancelled'");

    const ragMigration = migrations.find((m) => m.name === '004_rag_chunks_and_cache.sql');
    expect(ragMigration).toBeDefined();
    expect(ragMigration?.sql).toContain('CREATE EXTENSION IF NOT EXISTS vector');
    expect(ragMigration?.sql).toContain('CREATE TABLE IF NOT EXISTS document_chunks');
    expect(ragMigration?.sql).toContain('CREATE TABLE IF NOT EXISTS model_cache');
    expect(ragMigration?.sql).toContain('CREATE TABLE IF NOT EXISTS model_usage_logs');
    expect(ragMigration?.sql).toContain('USING hnsw (embedding vector_cosine_ops)');
    expect(ragMigration?.sql).toContain('USING GIN (search_vector)');

    const kgMigration = migrations.find((m) => m.name === '005_knowledge_graph.sql');
    expect(kgMigration).toBeDefined();
    for (const table of ['kg_node', 'kg_alias', 'kg_edge', 'kg_evidence', 'kg_merge_audit']) {
      expect(kgMigration?.sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    expect(kgMigration?.sql).toContain('CHECK ((node_id IS NULL) <> (edge_id IS NULL))');
    expect(kgMigration?.sql).toContain('idx_kg_edge_src_type');
    expect(kgMigration?.sql).toContain('idx_kg_edge_dst_type');
  });
});

describe('runMigrations', () => {
  it('applies only pending migrations inside transactions and skips already-applied ones', async () => {
    const executed: string[] = [];

    const client: QueryExecutor & { release: () => void } = {
      query: vi.fn(async <T>(sql: string) => {
        executed.push(sql.trim());
        if (sql.includes('SELECT name FROM schema_migrations')) {
          return { rows: [{ name: '001_already_applied.sql' }], rowCount: 1 } as QueryResult<T>;
        }
        return { rows: [], rowCount: 0 } as QueryResult<T>;
      }),
      release: vi.fn(),
    };

    const pool: TransactionalPool = {
      query: client.query,
      connect: vi.fn(async () => client),
    };

    const applied = await runMigrations(pool, [
      { name: '001_already_applied.sql', sql: 'SELECT 1;' },
      { name: '002_new_migration.sql', sql: 'CREATE TABLE example (id INT);' },
    ]);

    expect(applied).toEqual(['002_new_migration.sql']);
    expect(executed).toContain('CREATE TABLE example (id INT);');
    expect(executed).not.toContain('SELECT 1;');
    expect(executed).toContain('BEGIN');
    expect(executed).toContain('COMMIT');
  });

  it('rolls back and rethrows when a migration fails', async () => {
    const executed: string[] = [];
    const client: QueryExecutor & { release: () => void } = {
      query: vi.fn(async <T>(sql: string) => {
        executed.push(sql.trim());
        if (sql.includes('SELECT name FROM schema_migrations')) {
          return { rows: [], rowCount: 0 } as QueryResult<T>;
        }
        if (sql.includes('BROKEN SQL')) {
          throw new Error('syntax error');
        }
        return { rows: [], rowCount: 0 } as QueryResult<T>;
      }),
      release: vi.fn(),
    };
    const pool: TransactionalPool = {
      query: client.query,
      connect: vi.fn(async () => client),
    };

    await expect(runMigrations(pool, [{ name: '002_bad.sql', sql: 'BROKEN SQL' }])).rejects.toThrow(
      'syntax error',
    );
    expect(executed).toContain('ROLLBACK');
    expect(client.release).toHaveBeenCalled();
  });
});
