export {
  createPool,
  type QueryExecutor,
  type QueryResult,
  type TransactionalClient,
  type TransactionalPool,
} from './client.js';
export { loadMigrations, runMigrations, type MigrationFile } from './migrate.js';
export {
  getDocumentCacheHeaders,
  markMissingDocumentsRemoved,
  savePageLinks,
  saveRawPage,
  touchDocumentUnchanged,
  upsertVersionedDocument,
  type SaveRawPageInput,
  type UpsertDocumentInput,
  type UpsertDocumentResult,
} from './repositories/document-repository.js';
export {
  createCrawl,
  incrementCrawlCounters,
  markDlqJobResolved,
  markDlqJobRetried,
  updateCrawlStatus,
  upsertDlqJob,
  type CrawlRecord,
  type CreateCrawlInput,
  type DlqJobRecord,
  type DlqJobStatus,
  type UpsertDlqJobInput,
} from './repositories/crawl-dlq-repository.js';
export { findUserByEmail, upsertUser, type UserRecord } from './repositories/user-repository.js';
export { buildSampleExport, type ExportedDocument, type SampleExportPayload } from './export.js';
export {
  getCrawlById,
  getDlqJobById,
  getDocumentById,
  getDocumentVersions,
  getRawPageById,
  listCrawls,
  listDlqJobs,
  listDocuments,
  searchDocuments,
  type DocumentDetailRow,
  type DocumentSummaryRow,
  type DocumentVersionRow,
  type PaginatedResult,
  type RawPageRow,
  type SearchResultRow,
} from './repositories/query-repository.js';
