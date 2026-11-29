import type { ContentBlock } from '@scraper/shared';
import type { QueryExecutor } from './client.js';

interface DocumentExportRow {
  readonly id: string;
  readonly site: string;
  readonly url: string;
  readonly status: 'active' | 'removed';
  readonly current_version: number;
  readonly title: string;
  readonly content_blocks: readonly ContentBlock[];
  readonly site_fields: Readonly<Record<string, unknown>>;
  readonly content_hash: string;
  readonly last_crawled_at: string;
}

interface VersionExportRow {
  readonly document_id: string;
  readonly version_number: number;
  readonly title: string;
  readonly content_blocks: readonly ContentBlock[];
  readonly site_fields: Readonly<Record<string, unknown>>;
  readonly content_hash: string;
  readonly crawled_at: string;
}

export interface ExportedDocument extends DocumentExportRow {
  readonly versions: readonly VersionExportRow[];
}

export interface SampleExportPayload {
  readonly exportedAt: string;
  readonly summary: {
    readonly totalDocuments: number;
    readonly countsBySite: Readonly<Record<string, number>>;
    readonly multiVersionDocumentCount: number;
  };
  readonly documents: readonly ExportedDocument[];
}

export async function buildSampleExport(
  db: QueryExecutor,
  options: { readonly perSiteLimit?: number } = {},
): Promise<SampleExportPayload> {
  const perSiteLimit = options.perSiteLimit ?? 120;

  const docsResult = await db.query<DocumentExportRow>(
    `SELECT id, site, url, status, current_version, title,
            content_blocks, site_fields, content_hash, last_crawled_at
     FROM (
       SELECT d.*,
              ROW_NUMBER() OVER (PARTITION BY d.site ORDER BY d.current_version DESC, d.last_crawled_at DESC) AS rn
       FROM documents d
     ) ranked
     WHERE rn <= $1
     ORDER BY site ASC, current_version DESC, last_crawled_at DESC`,
    [perSiteLimit],
  );

  const multiVersionIds = docsResult.rows
    .filter((doc) => doc.current_version > 1)
    .map((doc) => doc.id);

  const versionsByDoc = new Map<string, VersionExportRow[]>();
  if (multiVersionIds.length > 0) {
    const versionsResult = await db.query<VersionExportRow>(
      `SELECT document_id, version_number, title, content_blocks,
              site_fields, content_hash, crawled_at
       FROM document_versions
       WHERE document_id = ANY($1::uuid[])
       ORDER BY document_id ASC, version_number ASC`,
      [multiVersionIds],
    );

    for (const version of versionsResult.rows) {
      const existing = versionsByDoc.get(version.document_id) ?? [];
      versionsByDoc.set(version.document_id, [...existing, version]);
    }
  }

  const countsBySite: Record<string, number> = {};
  const documents: ExportedDocument[] = docsResult.rows.map((doc) => {
    countsBySite[doc.site] = (countsBySite[doc.site] ?? 0) + 1;
    return Object.freeze({
      ...doc,
      versions: Object.freeze(versionsByDoc.get(doc.id) ?? []),
    });
  });

  return Object.freeze({
    exportedAt: new Date().toISOString(),
    summary: Object.freeze({
      totalDocuments: documents.length,
      countsBySite: Object.freeze(countsBySite),
      multiVersionDocumentCount: multiVersionIds.length,
    }),
    documents: Object.freeze(documents),
  });
}
