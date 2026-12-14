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
export {
  deactivateDocumentChunks,
  deactivateRemovedDocumentChunks,
  formatPgVector,
  getActiveChunksForDocument,
  getChunkStats,
  parsePgVector,
  replaceDocumentChunks,
  type ChunkProfile,
  type ChunkProfileStats,
  type ChunkUpsertInput,
  type DocumentChunkRow,
  type ReplaceDocumentChunksInput,
  type ReplaceDocumentChunksResult,
} from './repositories/chunk-repository.js';
export {
  createPostgresModelCacheStore,
  createPostgresUsageRecorder,
  getModelUsageSummary,
  type PersistedUsageBucket,
  type PersistedUsageSummary,
} from './repositories/model-cache-repository.js';
export {
  searchChunksByKeyword,
  searchChunksByVector,
  type ChunkCandidateRow,
  type ChunkKeywordSearchInput,
  type ChunkVectorSearchInput,
} from './repositories/chunk-search-repository.js';
export {
  addKgAlias,
  getKgStats,
  insertKgEvidence,
  recordKgMergeAudit,
  upsertKgEdge,
  upsertKgNode,
  type InsertKgEvidenceInput,
  type KgEdgeType,
  type KgNodeRow,
  type KgNodeType,
  type KgStats,
  type RecordKgMergeAuditInput,
  type UpsertKgEdgeInput,
  type UpsertKgNodeInput,
} from './repositories/kg-repository.js';
export {
  findKgNodesByTypeAndSurname,
  importPageLinksAsKgEdges,
  listKgMergeAudits,
  markKgMergeAuditChecked,
  pruneRemovedDocumentKgEvidence,
  pruneStaleDocumentKgEvidence,
  type ImportPageLinksResult,
  type KgCandidateNodeRow,
  type KgMergeAuditRow,
  type KgPruneResult,
} from './repositories/kg-maintenance-repository.js';
export {
  findSeedNodesForQuestion,
  getChunksByIds,
  searchKgNodes,
  traverseKgSubgraph,
  type KgEdgeEvidenceRow,
  type KgSubgraph,
  type KgSubgraphEdge,
  type KgSubgraphNode,
} from './repositories/kg-query-repository.js';
