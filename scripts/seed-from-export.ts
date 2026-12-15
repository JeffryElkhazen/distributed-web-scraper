import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  createCrawl,
  createPool,
  loadMigrations,
  runMigrations,
  saveRawPage,
  updateCrawlStatus,
  upsertVersionedDocument,
  type SampleExportPayload,
} from '@scraper/db';
import type { ContentBlock, SiteId } from '@scraper/shared';

const DEFAULT_DB_URL = 'postgresql://scraper:change_me_postgres_password@localhost:5432/scraper';
const DEFAULT_API_URL = 'http://localhost:3000';
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? 'change_me_admin_password';

function extractReadersFromBlocks(blocks: readonly ContentBlock[]): readonly string[] {
  const readers = new Set<string>();
  for (const block of blocks) {
    if (block.type !== 'table') {
      continue;
    }
    const readerCol = block.headers.findIndex((h) => /reader/i.test(h));
    if (readerCol < 0) {
      continue;
    }
    for (const row of block.rows) {
      const value = (row[readerCol] ?? '').trim();
      if (value && value.toLowerCase() !== 'group' && value.toLowerCase() !== 'unknown') {
        readers.add(value);
      }
    }
  }
  return Array.from(readers);
}

function enrichSiteFields(
  site: string,
  title: string,
  blocks: readonly ContentBlock[],
  siteFields: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...siteFields };

  if (site === 'librivox' && !Array.isArray(next['readers'])) {
    const readers = extractReadersFromBlocks(blocks);
    if (readers.length > 0) {
      next['readers'] = readers;
    }
  }

  if (site === 'standardebooks' && typeof next['author'] !== 'string') {
    const match = /,\s*by\s+([^-]+?)(?:\s*-\s*|$)/i.exec(title);
    if (match?.[1]) {
      next['author'] = match[1].trim();
    }
  }

  return next;
}

function shouldSkipExportDoc(site: string, url: string): boolean {
  if (site === 'standardebooks') {
    return /\/(feeds|downloads)\/?$/i.test(url);
  }
  return false;
}

async function triggerReindexViaApi(apiUrl: string): Promise<void> {
  const loginRes = await fetch(`${apiUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (!loginRes.ok) {
    throw new Error(`API login failed (${loginRes.status}): ${await loginRes.text()}`);
  }
  const { token } = (await loginRes.json()) as { token: string };

  for (const chunkProfile of ['compact', 'broad'] as const) {
    const reindexRes = await fetch(`${apiUrl}/index/reindex`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chunkProfile,
        force: false,
        importPageLinks: chunkProfile === 'compact',
      }),
    });
    if (!reindexRes.ok) {
      throw new Error(
        `Reindex (${chunkProfile}) failed (${reindexRes.status}): ${await reindexRes.text()}`,
      );
    }
    const body = (await reindexRes.json()) as { enqueuedDocuments: number; linksImported: number };
    console.log(
      `Enqueued ${body.enqueuedDocuments} documents for profile="${chunkProfile}" (linksImported=${body.linksImported}).`,
    );
  }
}

async function main(): Promise<void> {
  const shouldIndex = process.argv.includes('--index');
  const exportPath = resolve(process.cwd(), 'exports/sample-export.json');
  const databaseUrl = process.env['DATABASE_URL'] ?? DEFAULT_DB_URL;
  const apiUrl = process.env['EVAL_API_URL'] ?? DEFAULT_API_URL;

  const raw = await readFile(exportPath, 'utf8');
  const payload = JSON.parse(raw) as SampleExportPayload;

  const pool = createPool(databaseUrl);
  try {
    const migrations = await loadMigrations();
    await runMigrations(pool, migrations);

    const crawlBySite = new Map<string, string>();
    let seeded = 0;
    let skipped = 0;

    for (const doc of payload.documents) {
      if (shouldSkipExportDoc(doc.site, doc.url)) {
        skipped += 1;
        continue;
      }

      let crawlId = crawlBySite.get(doc.site);
      if (!crawlId) {
        const crawl = await createCrawl(pool, {
          site: doc.site,
          mode: 'full',
          seedUrl: doc.url,
          maxDepth: 3,
          maxPages: 500,
        });
        crawlId = crawl.id;
        crawlBySite.set(doc.site, crawlId);
      }

      const rawPageId = await saveRawPage(pool, {
        crawlId,
        site: doc.site,
        url: doc.url,
        statusCode: 200,
        rawHtml: `<html><head><title>${doc.title}</title></head><body>Seeded from sample-export.json</body></html>`,
        contentHash: doc.content_hash,
        fetchedAt: doc.last_crawled_at,
      });

      const enrichedFields = enrichSiteFields(
        doc.site,
        doc.title,
        doc.content_blocks,
        doc.site_fields,
      );

      await upsertVersionedDocument(pool, {
        crawlId,
        rawPageId,
        document: {
          site: doc.site as SiteId,
          url: doc.url,
          title: doc.title,
          blocks: doc.content_blocks,
          siteFields: enrichedFields,
          contentHash: doc.content_hash,
          links: [],
          crawledAt: doc.last_crawled_at,
        },
      });
      seeded += 1;
    }

    for (const crawlId of crawlBySite.values()) {
      await updateCrawlStatus(pool, crawlId, 'completed');
    }

    console.log(
      `Seeded ${seeded} documents into PostgreSQL (skipped ${skipped} collection feeds).`,
    );
  } finally {
    await pool.end();
  }

  if (shouldIndex) {
    await triggerReindexViaApi(apiUrl);
  } else {
    console.log('Tip: pass --index to enqueue compact + broad RAG & KG indexing jobs via the API.');
  }
}

void main().catch((err: unknown) => {
  console.error('Phase 2 seed failed:', err);
  process.exit(1);
});
