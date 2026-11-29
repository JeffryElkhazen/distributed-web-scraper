import { useEffect, useState } from 'react';
import type {
  ApiClient,
  ContentBlock,
  DocumentItem,
  DocumentVersionItem,
  RawPageItem,
} from '../api/client.js';

interface DocumentViewProps {
  readonly client: ApiClient;
  readonly documentId: string;
  readonly onBack: () => void;
}

function ContentBlockRenderer({ blocks }: { readonly blocks: readonly ContentBlock[] }) {
  return (
    <div>
      {blocks.map((block, index) => {
        if (block.type === 'heading') {
          const level = Math.min(6, Math.max(1, block.level));
          const Tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
          return <Tag key={index}>{block.text}</Tag>;
        }
        if (block.type === 'paragraph') {
          return <p key={index}>{block.text}</p>;
        }
        if (block.type === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul';
          return (
            <ListTag key={index}>
              {block.items.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ListTag>
          );
        }
        return (
          <table key={index} style={{ margin: '1rem 0' }}>
            {block.headers.length > 0 && (
              <thead>
                <tr>
                  {block.headers.map((header, i) => (
                    <th key={i}>{header}</th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {block.rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </div>
  );
}

export function DocumentView({ client, documentId, onBack }: DocumentViewProps) {
  const [doc, setDoc] = useState<DocumentItem | null>(null);
  const [versions, setVersions] = useState<readonly DocumentVersionItem[]>([]);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [rawPage, setRawPage] = useState<RawPageItem | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRawPage(null);
    setError(null);
    void Promise.all([client.getDocument(documentId), client.getDocumentVersions(documentId)])
      .then(([docRes, verRes]) => {
        setDoc(docRes);
        setVersions(verRes.versions);
        setSelectedVersion(docRes.current_version);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Failed to load document');
      });
  }, [client, documentId]);

  const loadRawHtml = async () => {
    if (!doc?.latest_raw_page_id) {
      return;
    }
    try {
      const raw = await client.getRawPage(doc.latest_raw_page_id);
      setRawPage(raw);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load raw HTML');
    }
  };

  if (error) {
    return (
      <div>
        <button className="btn btn-outline" type="button" onClick={onBack}>
          &larr; Back
        </button>
        <div className="error-box" style={{ marginTop: '1rem' }}>
          {error}
        </div>
      </div>
    );
  }

  if (!doc) {
    return <p>Loading document...</p>;
  }

  const activeVersion = versions.find((v) => v.version_number === selectedVersion);
  const displayBlocks = activeVersion?.content_blocks ?? doc.content_blocks;
  const displayFields = activeVersion?.site_fields ?? doc.site_fields;
  const displayHash = activeVersion?.content_hash ?? doc.content_hash;

  return (
    <div>
      <button className="btn btn-outline" type="button" onClick={onBack}>
        &larr; Back to Search
      </button>

      <div className="card" style={{ marginTop: '1rem' }}>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0 }}>{activeVersion?.title ?? doc.title}</h1>
          <span className="badge">{doc.site}</span>
          <span className={`badge ${doc.status === 'active' ? 'badge-ok' : 'badge-warn'}`}>
            {doc.status}
          </span>
        </div>

        <p style={{ margin: '0.5rem 0', fontSize: '0.9rem' }}>
          <strong>Source URL:</strong>{' '}
          <a href={doc.url} target="_blank" rel="noreferrer">
            {doc.url}
          </a>
        </p>

        <p style={{ margin: '0.25rem 0', fontSize: '0.8rem', color: '#64748b' }}>
          SHA-256: <code>{displayHash}</code>
        </p>

        {Object.keys(displayFields).length > 0 && (
          <div style={{ marginTop: '0.75rem' }}>
            <strong>Extracted Site Fields:</strong> <code>{JSON.stringify(displayFields)}</code>
          </div>
        )}
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>Version History ({versions.length})</h2>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          {versions.map((ver) => (
            <button
              key={ver.id}
              type="button"
              className={`btn btn-outline ${selectedVersion === ver.version_number ? 'active' : ''}`}
              onClick={() => setSelectedVersion(ver.version_number)}
            >
              v{ver.version_number} ({new Date(ver.crawled_at).toLocaleString()})
            </button>
          ))}
        </div>
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>Cleaned Structured Content (v{selectedVersion})</h2>
        <ContentBlockRenderer blocks={displayBlocks} />
      </div>

      {doc.links && doc.links.length > 0 && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Outgoing Links ({doc.links.length})</h2>
          <ul>
            {doc.links.slice(0, 30).map((link, idx) => (
              <li key={idx}>
                <a href={link.target_url} target="_blank" rel="noreferrer">
                  {link.link_text || link.target_url}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {doc.latest_raw_page_id && (
        <div className="card">
          <button className="btn btn-secondary" type="button" onClick={() => void loadRawHtml()}>
            {rawPage ? 'Reload Raw HTML' : 'Inspect Stored Raw HTML'}
          </button>
          {rawPage && (
            <div style={{ marginTop: '0.75rem' }}>
              <p style={{ fontSize: '0.85rem', color: '#475569' }}>
                HTTP {rawPage.status_code} · Fetched {new Date(rawPage.fetched_at).toLocaleString()}
                {rawPage.etag ? ` · ETag: ${rawPage.etag}` : ''}
              </p>
              <pre className="raw-pre">{rawPage.raw_html.slice(0, 4000)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
