import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { buildSampleExport, createPool } from '@scraper/db';

async function main(): Promise<void> {
  const databaseUrl =
    process.env['DATABASE_URL'] ??
    'postgresql://scraper:change_me_postgres_password@localhost:5432/scraper';
  const outputPath = resolve(process.argv[2] ?? 'exports/sample-export.json');

  const pool = createPool(databaseUrl);
  try {
    const payload = await buildSampleExport(pool, { perSiteLimit: 120 });
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, JSON.stringify(payload, null, 2), 'utf8');

    console.log(`Exported ${payload.summary.totalDocuments} documents to ${outputPath}`);
    console.log('Counts by site:', payload.summary.countsBySite);
    console.log('Multi-version documents:', payload.summary.multiVersionDocumentCount);
  } finally {
    await pool.end();
  }
}

void main().catch((err: unknown) => {
  console.error('Sample data export failed:', err);
  process.exit(1);
});
