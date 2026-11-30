import { useEffect, useState, type FormEvent } from 'react';
import type { ApiClient, DocumentItem, SearchHit } from '../api/client.js';
import { parseHighlightedSnippet } from '../utils/snippet.js';

interface SearchViewProps {
  readonly client: ApiClient;
  readonly onSelectDocument: (documentId: string) => void;
}

export function SearchView({ client, onSelectDocument }: SearchViewProps) {
  const [query, setQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [site, setSite] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);
  const [totalDocs, setTotalDocs] = useState(0);
  const [searchPage, setSearchPage] = useState(1);
  const [results, setResults] = useState<readonly SearchHit[] | null>(null);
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

  const runSearch = async (term: string, targetPage: number, targetSite: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await client.search(term, targetSite || undefined, targetPage, pageSize);
      setResults(res.results);
      setActiveQuery(term);
      setSearchPage(targetPage);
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

  const totalPages = Math.max(1, Math.ceil(totalDocs / pageSize));
  const rangeStart = totalDocs === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(totalDocs, page * pageSize);

  return (
    <div>
      {error && <div className="error-box">{error}</div>}

      <div className="card">
        <h2 style={{ marginTop: 0 }}>Full-Text Search</h2>
        <form className="form-row" onSubmit={(e) => void handleSearch(e)}>
          <div className="field" style={{ flex: 1, minWidth: 240 }}>
            <label htmlFor="search-q">Keywords</label>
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

          <button className="btn" type="submit" disabled={loading}>
            {loading ? 'Searching...' : 'Search'}
          </button>
          {results !== null && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setQuery('');
                setActiveQuery('');
                setResults(null);
              }}
            >
              Clear
            </button>
          )}
        </form>
      </div>

      {results !== null ? (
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
