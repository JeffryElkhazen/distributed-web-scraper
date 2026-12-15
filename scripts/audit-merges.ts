import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createPool, listKgMergeAudits, type KgMergeAuditRow } from '@scraper/db';
import { computeMergePrecision } from '@scraper/rag';

interface SavedMergeAuditFile {
  readonly generatedAt: string;
  readonly audits: readonly KgMergeAuditRow[];
  readonly precisionSummary: ReturnType<typeof computeMergePrecision>;
}

const DEFAULT_DB_URL = 'postgresql://scraper:change_me_postgres_password@localhost:5432/scraper';

async function loadExistingReviews(path: string): Promise<ReadonlyMap<string, KgMergeAuditRow>> {
  try {
    const raw = await readFile(path, 'utf8');
    const parsed = JSON.parse(raw) as SavedMergeAuditFile;
    return new Map(parsed.audits.map((row) => [row.id, row]));
  } catch {
    return new Map();
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env['DATABASE_URL'] ?? DEFAULT_DB_URL;
  const outPath = resolve(process.cwd(), 'eval/merge-audit.json');
  const existing = await loadExistingReviews(outPath);

  const pool = createPool(databaseUrl);
  try {
    const rows = await listKgMergeAudits(pool, 50);
    const mergedRows = rows.map((row) => {
      const prev = existing.get(row.id);
      if (prev?.handChecked) {
        return {
          ...row,
          handChecked: true,
          isCorrect: prev.isCorrect,
        };
      }
      return row;
    });

    const precisionSummary = computeMergePrecision(mergedRows);

    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(
      outPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          audits: mergedRows,
          precisionSummary,
        },
        null,
        2,
      ),
      'utf8',
    );

    console.log(`Saved ${mergedRows.length} merge audit rows to ${outPath}`);
    console.log(
      `Hand-checked: ${precisionSummary.checkedCount}, Correct: ${precisionSummary.correctCount}, Precision: ${(precisionSummary.precision * 100).toFixed(1)}%`,
    );
  } finally {
    await pool.end();
  }
}

void main().catch((err: unknown) => {
  console.error('Merge audit export failed:', err);
  process.exit(1);
});
