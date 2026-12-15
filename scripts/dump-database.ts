import { execFileSync } from 'node:child_process';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

async function main(): Promise<void> {
  const dbName = process.env['POSTGRES_DB'] ?? 'scraper';
  const dbUser = process.env['POSTGRES_USER'] ?? 'scraper';
  const outPath = resolve(process.cwd(), process.argv[2] ?? 'exports/phase2-db-dump.sql');

  const sqlDump = execFileSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'pg_dump',
      '-U',
      dbUser,
      '-d',
      dbName,
      '--clean',
      '--if-exists',
      '--no-owner',
    ],
    {
      encoding: 'utf8',
      maxBuffer: 100 * 1024 * 1024,
    },
  );

  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, sqlDump, 'utf8');
  const info = await stat(outPath);

  console.log(`Database dump written to ${outPath} (${(info.size / 1024).toFixed(1)} KB)`);
}

void main().catch((err: unknown) => {
  console.error('Database dump failed (ensure Docker Postgres is running):', err);
  process.exit(1);
});
