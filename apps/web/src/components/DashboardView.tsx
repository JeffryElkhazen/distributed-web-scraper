import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  ApiClient,
  AuthUser,
  CrawlItem,
  DlqItem,
  HealthResponse,
  IndexStatsResponse,
} from '../api/client.js';
import { Phase2TelemetrySection } from './Phase2TelemetrySection.js';

interface DashboardViewProps {
  readonly client: ApiClient;
  readonly user: AuthUser;
}

const SITES = [
  { id: 'books-toscrape', label: 'Books to Scrape (Static HTTP)' },
  { id: 'librivox', label: 'LibriVox (JS / Playwright)' },
  { id: 'standardebooks', label: 'Standard Ebooks (Pagination 500+)' },
  { id: 'test-server', label: 'Local Test Server (Faults & Benchmark)' },
] as const;

export function DashboardView({ client, user }: DashboardViewProps) {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [crawls, setCrawls] = useState<readonly CrawlItem[]>([]);
  const [dlq, setDlq] = useState<readonly DlqItem[]>([]);
  const [indexStats, setIndexStats] = useState<IndexStatsResponse | null>(null);
  const [statsUnavailable, setStatsUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Admin crawl form state
  const [site, setSite] = useState('books-toscrape');
  const [mode, setMode] = useState<'full' | 'incremental'>('full');
  const [maxPages, setMaxPages] = useState(50);
  const [maxDepth, setMaxDepth] = useState(3);
  const [launching, setLaunching] = useState(false);

  const isAdmin = user.role === 'admin';

  const refresh = useCallback(async () => {
    try {
      const [h, c] = await Promise.all([client.getHealth(), client.listCrawls()]);
      setHealth(h);
      setCrawls(c.items);

      if (isAdmin) {
        const d = await client.getDlq();
        setDlq(d.items);
      }

      try {
        const p2 = await client.getIndexStats();
        setIndexStats(p2);
        setStatsUnavailable(false);
      } catch {
        setStatsUnavailable(true);
      }

      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to refresh dashboard');
    }
  }, [client, isAdmin]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, 2500);
    return () => clearInterval(timer);
  }, [refresh]);

  const handleStartCrawl = async (event: FormEvent) => {
    event.preventDefault();
    setLaunching(true);
    setNotice(null);
    setError(null);
    try {
      const created = await client.startCrawl({
        site,
        mode,
        maxPages,
        maxDepth,
      });
      setNotice(`Started ${created.mode} crawl for ${created.site} (${created.id.slice(0, 8)})`);
      await refresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to start crawl');
    } finally {
      setLaunching(false);
    }
  };

  const handleRetryDlq = async (dlqId: string) => {
    setError(null);
    setNotice(null);
    try {
      await client.retryDlqJob(dlqId);
      setNotice(`Re-enqueued DLQ job ${dlqId.slice(0, 8)}`);
      await refresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to retry DLQ job');
    }
  };

  const handleCancelCrawl = async (crawlId: string) => {
    setError(null);
    setNotice(null);
    try {
      const res = await client.cancelCrawl(crawlId);
      setNotice(
        `Stopped crawl ${crawlId.slice(0, 8)} (removed ${res.removedQueuedJobs} queued jobs)`,
      );
      await refresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to stop crawl');
    }
  };

  return (
    <div>
      {error && <div className="error-box">{error}</div>}
      {notice && (
        <div className="card" style={{ background: '#ecfdf5', borderColor: '#86efac' }}>
          {notice}
        </div>
      )}

      <div className="metrics-grid">
        <div className="metric-card">
          <div className="metric-label">System Status</div>
          <div className="metric-value">{health?.status ?? '...'}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Active Workers</div>
          <div className="metric-value">{health?.activeWorkers ?? 0}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Queue Length</div>
          <div className="metric-value">{health?.queueLength ?? 0}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Active Jobs</div>
          <div className="metric-value">{health?.queue.active ?? 0}</div>
        </div>
        <div className="metric-card">
          <div className="metric-label">Completed Jobs</div>
          <div className="metric-value">{health?.queue.completed ?? 0}</div>
        </div>
      </div>

      {isAdmin && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Start New Crawl (Admin)</h2>
          <form className="form-row" onSubmit={(e) => void handleStartCrawl(e)}>
            <div className="field">
              <label htmlFor="site">Site</label>
              <select id="site" value={site} onChange={(e) => setSite(e.target.value)}>
                {SITES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="mode">Mode</label>
              <select
                id="mode"
                value={mode}
                onChange={(e) => setMode(e.target.value as 'full' | 'incremental')}
              >
                <option value="full">Full Crawl</option>
                <option value="incremental">Incremental Re-crawl</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="maxPages">Max Pages</label>
              <input
                id="maxPages"
                type="number"
                min={1}
                max={2000}
                value={maxPages}
                onChange={(e) => setMaxPages(Number(e.target.value))}
                style={{ width: 100 }}
              />
            </div>

            <div className="field">
              <label htmlFor="maxDepth">Max Depth</label>
              <input
                id="maxDepth"
                type="number"
                min={0}
                max={50}
                value={maxDepth}
                onChange={(e) => setMaxDepth(Number(e.target.value))}
                style={{ width: 90 }}
              />
            </div>

            <button className="btn" type="submit" disabled={launching}>
              {launching ? 'Starting...' : 'Start Crawl'}
            </button>
          </form>
        </div>
      )}

      <div className="card">
        <h2 style={{ marginTop: 0 }}>Crawl Progress (Live Polling)</h2>
        {crawls.length === 0 ? (
          <p style={{ color: '#64748b' }}>No crawls recorded yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Site</th>
                <th>Mode</th>
                <th>Status</th>
                <th>Fetched</th>
                <th>Updated</th>
                <th>Unchanged</th>
                <th>Failed</th>
                <th>Started</th>
                {isAdmin && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {crawls.map((c) => (
                <tr key={c.id}>
                  <td>{c.site}</td>
                  <td>{c.mode}</td>
                  <td>
                    <span
                      className={`badge ${
                        c.status === 'completed'
                          ? 'badge-ok'
                          : c.status === 'failed' || c.status === 'cancelled'
                            ? 'badge-err'
                            : 'badge-warn'
                      }`}
                    >
                      {c.status}
                    </span>
                  </td>
                  <td>{c.pages_fetched}</td>
                  <td>{c.pages_updated}</td>
                  <td>{c.pages_unchanged}</td>
                  <td>{c.pages_failed}</td>
                  <td>{new Date(c.started_at).toLocaleTimeString()}</td>
                  {isAdmin && (
                    <td>
                      {c.status === 'running' || c.status === 'queued' ? (
                        <button
                          className="btn btn-secondary"
                          type="button"
                          onClick={() => void handleCancelCrawl(c.id)}
                        >
                          Stop
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {isAdmin && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Dead-Letter Queue (Failed Jobs)</h2>
          {dlq.length === 0 ? (
            <p style={{ color: '#64748b' }}>No failed jobs in the Dead-Letter Queue.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Site</th>
                  <th>URL</th>
                  <th>Attempts</th>
                  <th>Last Error</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {dlq.map((job) => (
                  <tr key={job.id}>
                    <td>{job.site}</td>
                    <td style={{ wordBreak: 'break-all' }}>{job.url}</td>
                    <td>{job.attempts}</td>
                    <td>{job.last_error}</td>
                    <td>
                      <span
                        className={`badge ${
                          job.status === 'resolved'
                            ? 'badge-ok'
                            : job.status === 'retried'
                              ? 'badge-warn'
                              : 'badge-err'
                        }`}
                      >
                        {job.status === 'retried' ? 'retrying' : job.status}
                      </span>
                    </td>
                    <td>
                      {job.status === 'resolved' ? (
                        <span style={{ fontSize: '0.85rem', color: '#15803d', fontWeight: 600 }}>
                          Succeeded
                        </span>
                      ) : (
                        <button
                          className="btn"
                          type="button"
                          onClick={() => void handleRetryDlq(job.id)}
                        >
                          {job.status === 'retried' ? 'Retry Again' : 'Retry'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      <Phase2TelemetrySection
        client={client}
        isAdmin={isAdmin}
        stats={indexStats}
        statsUnavailable={statsUnavailable}
        onNotice={(msg) => {
          setError(null);
          setNotice(msg);
        }}
        onError={(msg) => {
          setNotice(null);
          setError(msg);
        }}
        onRefresh={refresh}
      />
    </div>
  );
}
