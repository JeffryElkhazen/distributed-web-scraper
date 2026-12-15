import { useState, type FormEvent } from 'react';
import type { ApiClient, ChunkProfile, IndexStatsResponse } from '../api/client.js';
import { formatCacheHitRate, formatUsd } from '../utils/citations.js';

interface Phase2TelemetrySectionProps {
  readonly client: ApiClient;
  readonly isAdmin: boolean;
  readonly stats: IndexStatsResponse | null;
  readonly statsUnavailable: boolean;
  readonly onNotice: (message: string) => void;
  readonly onError: (message: string) => void;
  readonly onRefresh: () => Promise<void>;
}

export function Phase2TelemetrySection({
  client,
  isAdmin,
  stats,
  statsUnavailable,
  onNotice,
  onError,
  onRefresh,
}: Phase2TelemetrySectionProps) {
  const [reindexSite, setReindexSite] = useState('');
  const [chunkProfile, setChunkProfile] = useState<ChunkProfile>('compact');
  const [force, setForce] = useState(false);
  const [importPageLinks, setImportPageLinks] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleReindex = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      const res = await client.triggerReindex({
        site: reindexSite || undefined,
        chunkProfile,
        force,
        importPageLinks,
      });
      onNotice(
        `Enqueued ${res.enqueuedDocuments} document(s) for ${res.chunkProfile} RAG + KG indexing` +
          (res.linksImported > 0 ? ` and imported ${res.linksImported} page_links edges.` : '.'),
      );
      await onRefresh();
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Failed to trigger re-index');
    } finally {
      setSubmitting(false);
    }
  };

  if (statsUnavailable) {
    return (
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Phase 2 RAG &amp; Knowledge Graph Telemetry</h2>
        <p style={{ color: '#64748b', marginBottom: 0 }}>
          Phase 2 RAG/GraphRAG services are not configured on this API instance (HTTP 503).
        </p>
      </div>
    );
  }

  if (!stats) {
    return null;
  }

  const totalActiveChunks = stats.chunks.reduce((sum, c) => sum + c.activeChunks, 0);

  return (
    <>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Phase 2 RAG &amp; Knowledge Graph Telemetry</h2>

        <div className="metrics-grid">
          <div className="metric-card">
            <div className="metric-label">Active Chunks</div>
            <div className="metric-value">{totalActiveChunks}</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">KG Nodes / Edges</div>
            <div className="metric-value">
              {stats.kg.totalNodes} / {stats.kg.totalEdges}
            </div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Aliases / Merges</div>
            <div className="metric-value">
              {stats.kg.totalAliases} / {stats.kg.totalMergeAudits}
            </div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Model Cache Hit Rate</div>
            <div className="metric-value">
              {formatCacheHitRate(stats.usage.cacheHits, stats.usage.totalCalls)}
            </div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Est. Cost (Hosted Eq.)</div>
            <div className="metric-value" style={{ fontSize: '1.25rem' }}>
              {formatUsd(stats.usage.totalEstimatedCostUsd)} (
              {formatUsd(stats.usage.totalHostedEquivalentCostUsd)})
            </div>
          </div>
        </div>

        <div className="telemetry-split">
          <div>
            <h4 style={{ margin: '0 0 0.4rem' }}>Chunk Profiles</h4>
            {stats.chunks.length === 0 ? (
              <p style={{ color: '#64748b', fontSize: '0.88rem' }}>No chunks indexed yet.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Profile</th>
                    <th>Active Chunks</th>
                    <th>Docs</th>
                    <th>Inactive</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.chunks.map((c) => (
                    <tr key={c.chunkProfile}>
                      <td>{c.chunkProfile}</td>
                      <td>{c.activeChunks}</td>
                      <td>{c.activeDocuments}</td>
                      <td>{c.inactiveChunks}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div>
            <h4 style={{ margin: '0 0 0.4rem' }}>Phase 2 BullMQ Queues</h4>
            <table>
              <thead>
                <tr>
                  <th>Queue</th>
                  <th>Waiting</th>
                  <th>Active</th>
                  <th>Completed</th>
                  <th>Failed</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>rag-index-jobs</td>
                  <td>{stats.queues.ragIndex.waiting}</td>
                  <td>{stats.queues.ragIndex.active}</td>
                  <td>{stats.queues.ragIndex.completed}</td>
                  <td>{stats.queues.ragIndex.failed}</td>
                </tr>
                <tr>
                  <td>kg-extract-jobs</td>
                  <td>{stats.queues.kgExtract.waiting}</td>
                  <td>{stats.queues.kgExtract.active}</td>
                  <td>{stats.queues.kgExtract.completed}</td>
                  <td>{stats.queues.kgExtract.failed}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {isAdmin && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>RAG &amp; KG Re-Indexing (Admin)</h2>
          <form className="form-row" onSubmit={(e) => void handleReindex(e)}>
            <div className="field">
              <label htmlFor="reindex-site">Site Scope</label>
              <select
                id="reindex-site"
                value={reindexSite}
                onChange={(e) => setReindexSite(e.target.value)}
              >
                <option value="">All Active Sites</option>
                <option value="books-toscrape">Books to Scrape</option>
                <option value="librivox">LibriVox</option>
                <option value="standardebooks">Standard Ebooks</option>
                <option value="test-server">Local Test Server</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="reindex-profile">Chunk Profile</label>
              <select
                id="reindex-profile"
                value={chunkProfile}
                onChange={(e) => setChunkProfile(e.target.value as ChunkProfile)}
              >
                <option value="compact">compact (450 tok)</option>
                <option value="broad">broad (900 tok)</option>
              </select>
            </div>

            <label className="checkbox-inline" htmlFor="reindex-force">
              <input
                id="reindex-force"
                type="checkbox"
                checked={force}
                onChange={(e) => setForce(e.target.checked)}
              />
              Force re-enqueue
            </label>

            <label className="checkbox-inline" htmlFor="reindex-links">
              <input
                id="reindex-links"
                type="checkbox"
                checked={importPageLinks}
                onChange={(e) => setImportPageLinks(e.target.checked)}
              />
              Import page_links edges
            </label>

            <button className="btn" type="submit" disabled={submitting}>
              {submitting ? 'Enqueueing...' : 'Enqueue Re-Index'}
            </button>
          </form>
        </div>
      )}
    </>
  );
}
