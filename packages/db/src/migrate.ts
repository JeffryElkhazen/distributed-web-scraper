import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TransactionalPool } from './client.js';

export interface MigrationFile {
  readonly name: string;
  readonly sql: string;
}

const currentDir = dirname(fileURLToPath(import.meta.url));
const defaultMigrationsDir = join(currentDir, '..', 'migrations');

export async function loadMigrations(
  migrationsDir: string = defaultMigrationsDir,
): Promise<readonly MigrationFile[]> {
  const entries = await readdir(migrationsDir);
  const sqlFiles = entries.filter((file) => file.endsWith('.sql')).sort();

  const loaded = await Promise.all(
    sqlFiles.map(async (name) => ({
      name,
      sql: await readFile(join(migrationsDir, name), 'utf8'),
    })),
  );

  return Object.freeze(loaded);
}

export async function runMigrations(
  pool: TransactionalPool,
  migrations?: readonly MigrationFile[],
): Promise<readonly string[]> {
  const files = migrations ?? (await loadMigrations());

  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const appliedResult = await pool.query<{ name: string }>(
    'SELECT name FROM schema_migrations ORDER BY name ASC',
  );
  const appliedSet = new Set(appliedResult.rows.map((row) => row.name));

  const newlyApplied: string[] = [];

  for (const migration of files) {
    if (appliedSet.has(migration.name)) {
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [migration.name]);
      await client.query('COMMIT');
      newlyApplied.push(migration.name);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  return Object.freeze(newlyApplied);
}
