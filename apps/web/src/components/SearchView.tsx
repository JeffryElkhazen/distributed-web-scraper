import { useEffect, useState, type FormEvent } from 'react';
import type {
  ApiClient,
  ChunkProfile,
  DocumentItem,
  HybridSearchResult,
  SearchHit,
} from '../api/client.js';
import { parseHighlightedSnippet } from '../utils/snippet.js';

interface SearchViewProps {
  readonly client: ApiClient;
  readonly onSelectDocument: (documentId: string) => void;
}

export function SearchView({ client, onSelectDocument }: SearchViewProps) {
  const [searchMode, setSearchMode] = useState<'fts' | 'hybrid'>('fts');
  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [site, setSite] = useState('');
  const [chunkProfile, setChunkProfile] = useState<ChunkProfile>('compact');
  const [hybridTopK, setHybridTopK] = useState(10);
  const [rerank, setRerank] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);
  const [totalDocs, setTotalDocs] = useState(0);
  const [searchPage, setSearchPage] = useState(1);
  const [results, setResults] = useState<readonly SearchHit[] | null>(null);
  const [hybridResults, setHybridResults] = useState<readonly HybridSearchResult[] | null>(null);
  const [hybridReranked, setHybridReranked] = useState(false);
  const [recentDocs, setRecentDocs] = useState<readonly DocumentItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setBrowsing(true);
    void client
      .listDocuments(site || undefined, page, pageSize)
      .then((res) => {
        if (!cancelled) {
          setRecentDocs(res.items);
          setTotalDocs(res.total);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load documents');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBrowsing(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [client, site, page, pageSize]);

  const runSearch = async (
    term: string,
    targetPage: number,
    targetSite: string,
    targetMode: 'fts' | 'hybrid' = searchMode,
  ) => {
    setLoading(true);
    setError(null);
    try {
      if (targetMode === 'hybrid') {
        const res = await client.hybridSearch({
          query: term,
          site: targetSite || undefined,
          chunkProfile,
          topK: hybridTopK,
          rerank,
        });
        setHybridResults(res.results);
        setHybridReranked(res.reranked);
        setResults(null);
      } else {
        const res = await client.search(term, targetSite || undefined, targetPage, pageSize);
        setResults(res.results);
        setHybridResults(null);
        setSearchPage(targetPage);
      }
      setActiveQuery(term);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setLoading(false);
    }
  };

  const handleSearch = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setResults(null);
      setHybridResults(null);
      setActiveQuery('');
      return;
    }
    await runSearch(trimmed, 1, site);
  };

  const handleSiteChange = (nextSite: string) => {
    setSite(nextSite);
    setPage(1);
    if (activeQuery) {
      void runSearch(activeQuery, 1, nextSite);
    }
  };

  const handleModeChange = (nextMode: 'fts' | 'hybrid') => {
    setSearchMode(nextMode);
    if (activeQuery) {
      void runSearch(activeQuery, 1, site, nextMode);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalDocs / pageSize));
  const rangeStart = totalDocs === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(totalDocs, page * pageSize);

  return (
    <div>
      {error && <div className="error-box">{error}</div>}

      <div className="card">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.75rem',
            marginBottom: '0.75rem',
          }}
        >
          <h2 style={{ margin: 0 }}>
            {searchMode === 'hybrid' ? 'Hybrid FTS + Vector Search' : 'Full-Text Search'}
          </h2>
          <div className="mode-toggle" role="group" aria-label="Search Mode">
            <button
              type="button"
              className={`btn btn-outline ${searchMode === 'fts' ? 'active' : ''}`}
              onClick={() => handleModeChange('fts')}
            >
              Full-Text (Phase 1)
            </button>
            <button
              type="button"
              className={`btn btn-outline ${searchMode === 'hybrid' ? 'active' : ''}`}
              onClick={() => handleModeChange('hybrid')}
            >
              Hybrid FTS + Vector (Phase 2)
            </button>
          </div>
        </div>
        <form className="form-row" onSubmit={(e) => void handleSearch(e)}>
          <div className="field" style={{ flex: 1, minWidth: 240 }}>
            <label htmlFor="search-q">Keywords / Semantic Query</label>
            <input
              id="search-q"
              type="search"
              placeholder="Search books, authors, subjects, tables..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="search-site">Site Filter</label>
            <select
              id="search-site"
              value={site}
              onChange={(e) => handleSiteChange(e.target.value)}
            >
              <option value="">All Sites</option>
              <option value="books-toscrape">Books to Scrape</option>
              <option value="librivox">LibriVox</option>
              <option value="standardebooks">Standard Ebooks</option>
              <option value="test-server">Local Test Server</option>
            </select>
          </div>

          {searchMode === 'hybrid' ? (
            <>
              <div className="field">
                <label htmlFor="hybrid-profile">Chunk Profile</label>
                <select
                  id="hybrid-profile"
                  value={chunkProfile}
                  onChange={(e) => setChunkProfile(e.target.value as ChunkProfile)}
                >
                  <option value="compact">compact</option>
                  <option value="broad">broad</option>
                </select>
              </div>

              <div className="field">
                <label htmlFor="hybrid-topk">Top-K</label>
                <select
                  id="hybrid-topk"
                  value={hybridTopK}
                  onChange={(e) => setHybridTopK(Number(e.target.value))}
                >
                  <option value={5}>5</option>
                  <option value={10}>10</option>
                  <option value={20}>20</option>
                </select>
              </div>

              <label className="checkbox-inline" htmlFor="hybrid-rerank">
                <input
                  id="hybrid-rerank"
                  type="checkbox"
                  checked={rerank}
                  onChange={(e) => setRerank(e.target.checked)}
                />
                LLM Rerank
              </label>
            </>
          ) : (
            <div className="field">
              <label htmlFor="page-size">Per Page</label>
              <select
                id="page-size"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                  setSearchPage(1);
                }}
              >
                <option value={25}>25</option>
                <option value={30}>30</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>
          )}

          <button className="btn" type="submit" disabled={loading}>
            {loading ? 'Searching...' : 'Search'}
          </button>
          {(results !== null || hybridResults !== null) && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setQuery('');
                setActiveQuery('');
                setResults(null);
                setHybridResults(null);
              }}
            >
              Clear
            </button>
          )}
        </form>
      </div>

      {hybridResults !== null ? (
        <div className="card">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.5rem',
              marginBottom: '0.75rem',
            }}
          >
            <h3 style={{ margin: 0 }}>
              Hybrid Chunk Results ({hybridResults.length}) for &ldquo;{activeQuery}&rdquo;
            </h3>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              <span className="badge">profile: {chunkProfile}</span>
              {hybridReranked && <span className="badge badge-ok">Reranked</span>}
            </div>
          </div>

          {hybridResults.length === 0 ? (
            <p style={{ color: '#64748b' }}>
              No matching chunks found. Ensure documents are indexed via RAG Indexer.
            </p>
          ) : (
            hybridResults.map((hit) => (
              <div key={hit.id} style={{ padding: '0.85rem 0', borderBottom: '1px solid #e2e8f0' }}>
                <div
                  style={{
                    display: 'flex',
                    gap: '0.45rem',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                  }}
                >
                  <button
                    type="button"
                    className="btn-link"
                    style={{ fontWeight: 700, fontSize: '1.02rem' }}
                    onClick={() => onSelectDocument(hit.documentId)}
                  >
                    {hit.title}
                  </button>
                  <span className="badge">{hit.site}</span>
                  <span className="badge">v{hit.documentVersion}</span>
                  <span className="badge badge-admin">RRF {hit.rrfScore.toFixed(4)}</span>
                  {hit.keywordRank !== null && <span className="badge">KW #{hit.keywordRank}</span>}
                  {hit.vectorRank !== null && <span className="badge">Vec #{hit.vectorRank}</span>}
                  {hit.rerankScore !== null && (
                    <span className="badge badge-ok">Rerank {hit.rerankScore.toFixed(2)}</span>
                  )}
                </div>
                {hit.headingPath.length > 0 && (
                  <div style={{ fontSize: '0.8rem', color: '#475569', marginTop: '0.2rem' }}>
                    {hit.headingPath.join(' › ')}
                  </div>
                )}
                <div style={{ fontSize: '0.78rem', color: '#64748b', marginBottom: '0.35rem' }}>
                  {hit.sourceUrl}
                </div>
                <p style={{ margin: 0 }}>{hit.snippet}</p>
              </div>
            ))
          )}
        </div>
      ) : results !== null ? (
        <div className="card">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.5rem',
              marginBottom: '0.75rem',
            }}
          >
            <h3 style={{ margin: 0 }}>
              Search Results ({results.length} on page {searchPage}) for &ldquo;{activeQuery}&rdquo;
            </h3>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={loading || searchPage <= 1}
                onClick={() => void runSearch(activeQuery, searchPage - 1, site)}
              >
                Previous
              </button>
              <span style={{ fontSize: '0.9rem', color: '#475569' }}>Page {searchPage}</span>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={loading || results.length < pageSize}
                onClick={() => void runSearch(activeQuery, searchPage + 1, site)}
              >
                Next
              </button>
            </div>
          </div>
          {results.length === 0 ? (
            <p style={{ color: '#64748b' }}>No matching documents found.</p>
          ) : (
            results.map((hit) => (
              <div key={hit.id} style={{ padding: '0.85rem 0', borderBottom: '1px solid #e2e8f0' }}>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="btn-outline"
                    style={{
                      border: 'none',
                      padding: 0,
                      fontWeight: 700,
                      fontSize: '1.05rem',
                      color: '#2563eb',
                      cursor: 'pointer',
                    }}
                    onClick={() => onSelectDocument(hit.id)}
                  >
                    {hit.title}
                  </button>
                  <span className="badge">{hit.site}</span>
                  <span className="badge">v{hit.current_version}</span>
                </div>
                <div style={{ fontSize: '0.8rem', color: '#64748b', marginBottom: '0.35rem' }}>
                  {hit.url}
                </div>
                <p style={{ margin: 0 }}>
                  {parseHighlightedSnippet(hit.snippet).map((seg, idx) =>
                    seg.highlighted ? (
                      <mark key={idx}>{seg.text}</mark>
                    ) : (
                      <span key={idx}>{seg.text}</span>
                    ),
                  )}
                </p>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="card">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.5rem',
              marginBottom: '0.75rem',
            }}
          >
            <div>
              <h3 style={{ margin: 0 }}>Browse Cleaned Documents</h3>
              <div style={{ fontSize: '0.85rem', color: '#64748b' }}>
                Showing {rangeStart}–{rangeEnd} of {totalDocs} documents
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={browsing || page <= 1}
                onClick={() => setPage(1)}
              >
                First
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={browsing || page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </button>
              <span style={{ fontSize: '0.9rem', color: '#475569' }}>
                Page {page} of {totalPages}
              </span>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={browsing || page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={browsing || page >= totalPages}
                onClick={() => setPage(totalPages)}
              >
                Last
              </button>
            </div>
          </div>

          {recentDocs.length === 0 ? (
            <p style={{ color: '#64748b' }}>
              {browsing ? 'Loading documents...' : 'No documents crawled yet.'}
            </p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Site</th>
                  <th>Version</th>
                  <th>Status</th>
                  <th>Last Crawled</th>
                </tr>
              </thead>
              <tbody>
                {recentDocs.map((doc) => (
                  <tr key={doc.id}>
                    <td>
                      <button
                        type="button"
                        onClick={() => onSelectDocument(doc.id)}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#2563eb',
                          fontWeight: 600,
                          cursor: 'pointer',
                          padding: 0,
                          textAlign: 'left',
                        }}
                      >
                        {doc.title}
                      </button>
                    </td>
                    <td>{doc.site}</td>
                    <td>v{doc.current_version}</td>
                    <td>
                      <span
                        className={`badge ${doc.status === 'active' ? 'badge-ok' : 'badge-warn'}`}
                      >
                        {doc.status}
                      </span>
                    </td>
                    <td>{new Date(doc.last_crawled_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
