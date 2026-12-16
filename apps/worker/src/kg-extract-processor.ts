import type {
  DocumentChunkRow,
  DocumentDetailRow,
  InsertKgEvidenceInput,
  KgCandidateNodeRow,
  KgNodeRow,
  KgNodeType,
  RecordKgMergeAuditInput,
  UpsertKgEdgeInput,
  UpsertKgNodeInput,
} from '@scraper/db';
import type { ModelProvider } from '@scraper/llm';
import type { KgExtractJobPayload } from '@scraper/queue';
import {
  canonicalizeEntity,
  extractDeterministicKgFromDocument,
  extractKgFromChunk,
  findCompatiblePersonMatch,
  type KgExtractionPayload,
} from '@scraper/rag';

export interface KgExtractDbOps {
  getDocumentById(documentId: string): Promise<DocumentDetailRow | null>;
  getActiveChunksForDocument(
    documentId: string,
    chunkProfile?: 'compact' | 'broad',
  ): Promise<readonly DocumentChunkRow[]>;
  upsertKgNode(input: UpsertKgNodeInput): Promise<KgNodeRow>;
  addKgAlias(input: {
    readonly nodeId: string;
    readonly alias: string;
    readonly normalizedAlias: string;
  }): Promise<void>;
  upsertKgEdge(input: UpsertKgEdgeInput): Promise<string>;
  insertKgEvidence(input: InsertKgEvidenceInput): Promise<string>;
  findKgNodesByTypeAndSurname?:
    ((type: KgNodeType, surname: string) => Promise<readonly KgCandidateNodeRow[]>) | undefined;
  recordKgMergeAudit?: ((input: RecordKgMergeAuditInput) => Promise<void>) | undefined;
  upsertDlqJob(input: {
    readonly crawlId?: string | undefined;
    readonly site: string;
    readonly url: string;
    readonly depth: number;
    readonly attempts: number;
    readonly lastError: string;
  }): Promise<unknown>;
}

export interface KgExtractWorkerDeps {
  readonly modelProvider: ModelProvider;
  readonly dbOps: KgExtractDbOps;
  readonly resolveEntityKey?:
    | ((
        type: KgNodeType,
        rawName: string,
      ) => {
        readonly key: string;
        readonly canonicalName: string;
        readonly normalizedAlias: string;
      })
    | undefined;
  readonly log: {
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
  };
}

export interface KgExtractJobOutcome {
  readonly status:
    | 'extracted_deterministic'
    | 'extracted_llm'
    | 'skipped_table_chunk'
    | 'skipped_missing'
    | 'skipped_stale_version'
    | 'skipped_non_compact_profile'
    | 'rejected_invalid_ontology';
  readonly nodesPersisted?: number;
  readonly edgesPersisted?: number;
}

async function persistKgPayloadWithProvenance(input: {
  readonly payload: KgExtractionPayload;
  readonly documentId: string;
  readonly documentVersion: number;
  readonly chunkId: string;
  readonly sourceUrl: string;
  readonly deps: KgExtractWorkerDeps;
}): Promise<{ readonly nodesPersisted: number; readonly edgesPersisted: number }> {
  const nodeIdByComposite = new Map<string, string>();

  const resolveEntity = async (
    type: KgNodeType,
    rawName: string,
  ): Promise<{
    readonly key: string;
    readonly canonicalName: string;
    readonly normalizedAlias: string;
    readonly mergeRule: string | null;
    readonly confidence: number;
  }> => {
    if (input.deps.resolveEntityKey) {
      const custom = input.deps.resolveEntityKey(type, rawName);
      return { ...custom, mergeRule: null, confidence: 1.0 };
    }

    const tier1 = canonicalizeEntity(type, rawName);
    if (
      (type === 'Author' || type === 'Narrator') &&
      tier1.surname &&
      input.deps.dbOps.findKgNodesByTypeAndSurname
    ) {
      const candidates = await input.deps.dbOps.findKgNodesByTypeAndSurname(type, tier1.surname);
      const tier2 = findCompatiblePersonMatch(tier1, candidates);
      if (tier2 && tier2.targetNode.key !== tier1.key) {
        return {
          key: tier2.targetNode.key,
          canonicalName: tier2.targetNode.name,
          normalizedAlias: tier1.normalizedAlias,
          mergeRule: tier2.ruleName,
          confidence: tier2.confidence,
        };
      }
    }

    return {
      key: tier1.key,
      canonicalName: tier1.canonicalName,
      normalizedAlias: tier1.normalizedAlias,
      mergeRule: tier1.mergeRule,
      confidence: 1.0,
    };
  };

  const ensureNode = async (
    type: KgNodeType,
    rawName: string,
    props: Readonly<Record<string, unknown>>,
    span: string,
  ): Promise<string> => {
    const resolved = await resolveEntity(type, rawName);
    const trimmedRaw = rawName.trim();
    const cacheKey = `${type}::${resolved.key}`;
    const existingId = nodeIdByComposite.get(cacheKey);
    if (existingId) {
      await input.deps.dbOps.addKgAlias({
        nodeId: existingId,
        alias: trimmedRaw,
        normalizedAlias: resolved.normalizedAlias,
      });
      return existingId;
    }

    const row = await input.deps.dbOps.upsertKgNode({
      type,
      key: resolved.key,
      name: resolved.canonicalName,
      props,
    });
    await input.deps.dbOps.addKgAlias({
      nodeId: row.id,
      alias: trimmedRaw,
      normalizedAlias: resolved.normalizedAlias,
    });
    if (resolved.mergeRule && trimmedRaw !== row.name && input.deps.dbOps.recordKgMergeAudit) {
      await input.deps.dbOps.recordKgMergeAudit({
        nodeId: row.id,
        entityType: type,
        canonicalName: row.name,
        mergedAlias: trimmedRaw,
        ruleName: resolved.mergeRule,
        sourceUrl: input.sourceUrl,
        confidence: resolved.confidence,
      });
    }
    await input.deps.dbOps.insertKgEvidence({
      nodeId: row.id,
      documentId: input.documentId,
      documentVersion: input.documentVersion,
      chunkId: input.chunkId,
      sourceUrl: input.sourceUrl,
      span,
    });
    nodeIdByComposite.set(cacheKey, row.id);
    return row.id;
  };

  for (const node of input.payload.nodes) {
    await ensureNode(node.type, node.name, node.props, node.span);
  }

  let edgesPersisted = 0;
  for (const edge of input.payload.edges) {
    const srcId = await ensureNode(edge.from.type, edge.from.name, {}, edge.span);
    const dstId = await ensureNode(edge.to.type, edge.to.name, {}, edge.span);
    const edgeId = await input.deps.dbOps.upsertKgEdge({
      type: edge.type,
      srcId,
      dstId,
      props: edge.props,
    });
    await input.deps.dbOps.insertKgEvidence({
      edgeId,
      documentId: input.documentId,
      documentVersion: input.documentVersion,
      chunkId: input.chunkId,
      sourceUrl: input.sourceUrl,
      span: edge.span,
    });
    edgesPersisted += 1;
  }

  return {
    nodesPersisted: nodeIdByComposite.size,
    edgesPersisted,
  };
}

/**
 * Extracts Knowledge Graph facts for a single chunk:
 * - `metadata` chunks reuse Phase 1 selectors deterministically ($0 LLM cost)
 * - `table` chunks are skipped (table readers already captured deterministically)
 * - narrative chunks (`paragraph`/`list`) run ontology-validated LLM JSON extraction
 */
export async function processKgExtractJob(
  job: KgExtractJobPayload,
  deps: KgExtractWorkerDeps,
): Promise<KgExtractJobOutcome> {
  if (job.chunkProfile !== 'compact') {
    return Object.freeze({ status: 'skipped_non_compact_profile' });
  }

  const doc = await deps.dbOps.getDocumentById(job.documentId);
  if (!doc || doc.status === 'removed') {
    return Object.freeze({ status: 'skipped_missing' });
  }
  if (doc.current_version > job.documentVersion) {
    return Object.freeze({ status: 'skipped_stale_version' });
  }

  const activeChunks = await deps.dbOps.getActiveChunksForDocument(doc.id, job.chunkProfile);
  const chunk = activeChunks.find((c) => c.id === job.chunkId);
  if (!chunk) {
    return Object.freeze({ status: 'skipped_missing' });
  }

  if (chunk.block_types.includes('metadata')) {
    const detPayload = extractDeterministicKgFromDocument({
      site: doc.site,
      sourceUrl: doc.url,
      title: doc.title,
      siteFields: doc.site_fields,
    });
    const counts = await persistKgPayloadWithProvenance({
      payload: detPayload,
      documentId: doc.id,
      documentVersion: job.documentVersion,
      chunkId: chunk.id,
      sourceUrl: doc.url,
      deps,
    });
    return Object.freeze({
      status: 'extracted_deterministic',
      ...counts,
    });
  }

  if (chunk.block_types.includes('table')) {
    return Object.freeze({ status: 'skipped_table_chunk' });
  }

  const llmResult = await extractKgFromChunk({
    title: doc.title,
    site: doc.site,
    sourceUrl: doc.url,
    chunkText: chunk.content_text,
    modelProvider: deps.modelProvider,
    log: deps.log,
  });

  if (!llmResult.ok) {
    return Object.freeze({ status: 'rejected_invalid_ontology' });
  }

  const counts = await persistKgPayloadWithProvenance({
    payload: llmResult.data,
    documentId: doc.id,
    documentVersion: job.documentVersion,
    chunkId: chunk.id,
    sourceUrl: doc.url,
    deps,
  });

  return Object.freeze({
    status: 'extracted_llm',
    ...counts,
  });
}

export async function handleExhaustedKgExtractJob(
  job: KgExtractJobPayload,
  attempts: number,
  lastError: string,
  deps: KgExtractWorkerDeps,
): Promise<void> {
  await deps.dbOps.upsertDlqJob({
    site: job.site,
    url: job.sourceUrl,
    depth: 0,
    attempts: Math.max(1, attempts),
    lastError: `[kg-extract:v${job.documentVersion}:${job.chunkId}] ${lastError}`,
  });
  deps.log.error(
    `[kg-extract:${job.documentId}] moved chunk ${job.chunkId} to DLQ after ${attempts} attempts: ${lastError}`,
  );
}
