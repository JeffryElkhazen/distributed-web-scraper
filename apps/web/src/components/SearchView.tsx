import { useEffect, useState, type FormEvent } from 'react';
import type { ApiClient, DocumentItem, SearchHit } from '../api/client.js';
import { parseHighlightedSnippet } from '../utils/snippet.js';

interface SearchViewProps {
  readonly client: ApiClient;
  readonly onSelectDocument: (documentId: string) => void;
}

export function SearchView({ client, onSelectDocument }: SearchViewProps) {
  const [query, setQuery] = useState('');
  const [site, setSite] = useState('');
  const [results, setResults] = useState<readonly SearchHit[] | null>(null);
  const [recentDocs, setRecentDocs] = useState<readonly DocumentItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void client
      .listDocuments(site || undefined)
      .then((res) => setRecentDocs(res.items))
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Failed to load documents');
      });
  }, [client, site]);

  const handleSearch = async (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim()) {
      setResults(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await client.search(query.trim(), site || undefined);
      setResults(res.results);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setLoading(false);
    }
  };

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
            <select id="search-site" value={site} onChange={(e) => setSite(e.target.value)}>
              <option value="">All Sites</option>
              <option value="books-toscrape">Books to Scrape</option>
              <option value="librivox">LibriVox</option>
              <option value="standardebooks">Standard Ebooks</option>
              <option value="test-server">Local Test Server</option>
            </select>
          </div>

          <button className="btn" type="submit" disabled={loading}>
            {loading ? 'Searching...' : 'Search'}
          </button>
        </form>
      </div>

      {results !== null ? (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>
            Search Results ({results.length}) for &ldquo;{query}&rdquo;
          </h3>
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
          <h3 style={{ marginTop: 0 }}>Browse Recent Cleaned Documents</h3>
          {recentDocs.length === 0 ? (
            <p style={{ color: '#64748b' }}>No documents crawled yet.</p>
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
