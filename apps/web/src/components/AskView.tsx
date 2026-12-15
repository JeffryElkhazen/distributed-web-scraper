import { useState, type FormEvent } from 'react';
import type {
  ApiClient,
  AskResponse,
  ChunkProfile,
  GraphSubgraph,
  GraphSubgraphEdge,
  GraphSubgraphNode,
} from '../api/client.js';
import { parseCitedAnswer } from '../utils/citations.js';
import { CytoscapeCanvas } from './CytoscapeCanvas.js';

interface AskViewProps {
  readonly client: ApiClient;
  readonly onSelectDocument: (documentId: string) => void;
  readonly onOpenSubgraph: (subgraph: GraphSubgraph) => void;
}

const EXAMPLE_QUESTIONS = [
  'Which books by Jane Austen appear across the scraped catalogs?',
  'Who narrated Pride and Prejudice on LibriVox?',
  'What is the ISBN of a non-existent Martian cookbook?',
] as const;

export function AskView({ client, onSelectDocument, onOpenSubgraph }: AskViewProps) {
  const [question, setQuestion] = useState('');
  const [mode, setMode] = useState<'rag' | 'graph'>('rag');
  const [site, setSite] = useState('');
  const [chunkProfile, setChunkProfile] = useState<ChunkProfile>('compact');
  const [topK, setTopK] = useState(6);
  const [depth, setDepth] = useState(2);
  const [rerank, setRerank] = useState(false);
  const [includeLinkEdges, setIncludeLinkEdges] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<AskResponse | null>(null);
  const [highlightedCitation, setHighlightedCitation] = useState<number | null>(null);
  const [previewNode, setPreviewNode] = useState<GraphSubgraphNode | null>(null);
  const [previewEdge, setPreviewEdge] = useState<GraphSubgraphEdge | null>(null);

  const submitQuestion = async (nextQuestion: string) => {
    const trimmed = nextQuestion.trim();
    if (!trimmed) {
      return;
    }

    setLoading(true);
    setError(null);
    setHighlightedCitation(null);
    setPreviewNode(null);
    setPreviewEdge(null);

    try {
      const result = await client.ask({
        question: trimmed,
        mode,
        site: site || undefined,
        chunkProfile,
        topK,
        rerank,
        ...(mode === 'graph' ? { depth, includeLinkEdges } : {}),
      });
      setResponse(result);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to run question answering');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitQuestion(question);
  };

  const handleModeSwitch = (nextMode: 'rag' | 'graph') => {
    setMode(nextMode);
    setTopK(nextMode === 'graph' ? 8 : 6);
  };

  const validSourceIndices = new Set(response?.citations.map((c) => c.sourceIndex) ?? []);
  const answerSegments = response ? parseCitedAnswer(response.answer, validSourceIndices) : [];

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
            marginBottom: '0.9rem',
          }}
        >
          <h2 style={{ margin: 0 }}>Ask the Knowledge Base</h2>
          <div className="mode-toggle" role="group" aria-label="QA Mode">
            <button
              type="button"
              className={`btn btn-outline ${mode === 'rag' ? 'active' : ''}`}
              onClick={() => handleModeSwitch('rag')}
            >
              Hybrid RAG
            </button>
            <button
              type="button"
              className={`btn btn-outline ${mode === 'graph' ? 'active' : ''}`}
              onClick={() => handleModeSwitch('graph')}
            >
              GraphRAG (Multi-Hop)
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="field" style={{ marginBottom: '0.85rem' }}>
            <label htmlFor="ask-question">Question</label>
            <textarea
              id="ask-question"
              rows={2}
              placeholder="Ask a single-fact, multi-source, or multi-hop question grounded in scraped books & literature..."
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
          </div>

          <div className="form-row">
            <div className="field">
              <label htmlFor="ask-site">Site Filter</label>
              <select id="ask-site" value={site} onChange={(e) => setSite(e.target.value)}>
                <option value="">All Sites</option>
                <option value="books-toscrape">Books to Scrape</option>
                <option value="librivox">LibriVox</option>
                <option value="standardebooks">Standard Ebooks</option>
                <option value="test-server">Local Test Server</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="ask-profile">Chunk Profile</label>
              <select
                id="ask-profile"
                value={chunkProfile}
                onChange={(e) => setChunkProfile(e.target.value as ChunkProfile)}
              >
                <option value="compact">compact (450 tok)</option>
                <option value="broad">broad (900 tok)</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="ask-topk">Top-K</label>
              <select id="ask-topk" value={topK} onChange={(e) => setTopK(Number(e.target.value))}>
                <option value={4}>4</option>
                <option value={6}>6</option>
                <option value={8}>8</option>
                <option value={12}>12</option>
              </select>
            </div>

            {mode === 'graph' && (
              <div className="field">
                <label htmlFor="ask-depth">Graph Depth</label>
                <select
                  id="ask-depth"
                  value={depth}
                  onChange={(e) => setDepth(Number(e.target.value))}
                >
                  <option value={1}>1 hop</option>
                  <option value={2}>2 hops</option>
                  <option value={3}>3 hops</option>
                  <option value={4}>4 hops</option>
                </select>
              </div>
            )}

            <label className="checkbox-inline" htmlFor="ask-rerank">
              <input
                id="ask-rerank"
                type="checkbox"
                checked={rerank}
                onChange={(e) => setRerank(e.target.checked)}
              />
              LLM Rerank (+Bonus)
            </label>

            {mode === 'graph' && (
              <label className="checkbox-inline" htmlFor="ask-links">
                <input
                  id="ask-links"
                  type="checkbox"
                  checked={includeLinkEdges}
                  onChange={(e) => setIncludeLinkEdges(e.target.checked)}
                />
                Include page_links
              </label>
            )}

            <button className="btn" type="submit" disabled={loading || !question.trim()}>
              {loading ? 'Thinking...' : mode === 'graph' ? 'Ask GraphRAG' : 'Ask RAG'}
            </button>
          </div>
        </form>

        <div className="chip-row" style={{ marginTop: '0.85rem' }}>
          <span style={{ fontSize: '0.8rem', color: '#64748b', alignSelf: 'center' }}>
            Examples:
          </span>
          {EXAMPLE_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              className="btn btn-outline chip-btn"
              onClick={() => setQuestion(q)}
            >
              {q}
            </button>
          ))}
        </div>
      </div>

      {response && (
        <>
          <div className="card">
            <div
              style={{
                display: 'flex',
                gap: '0.5rem',
                flexWrap: 'wrap',
                alignItems: 'center',
                marginBottom: '0.75rem',
              }}
            >
              <span className="badge badge-admin">
                {response.mode === 'graph' ? 'GraphRAG' : 'Hybrid RAG'}
              </span>
              <span className="badge">profile: {response.chunkProfile}</span>
              {response.mode === 'rag' && response.reranked && (
                <span className="badge badge-ok">Reranked</span>
              )}
              {response.citedSites.map((s) => (
                <span key={s} className="badge badge-ok">
                  {s}
                </span>
              ))}
              {response.removedInvalidCitations > 0 && (
                <span className="badge badge-warn">
                  Stripped {response.removedInvalidCitations} invalid citation(s)
                </span>
              )}
            </div>

            {response.refused && (
              <div className="refusal-box">
                <strong>Refused — Insufficient Evidence:</strong> The model did not find enough
                retrieved context to verify a grounded answer.
              </div>
            )}

            <div className="answer-body">
              {answerSegments.map((seg, idx) =>
                seg.type === 'citation' ? (
                  <button
                    key={idx}
                    type="button"
                    className={`citation-pill ${highlightedCitation === seg.sourceIndex ? 'active' : ''}`}
                    onClick={() => {
                      setHighlightedCitation(seg.sourceIndex);
                      document
                        .getElementById(`citation-card-${seg.sourceIndex}`)
                        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }}
                  >
                    {seg.raw}
                  </button>
                ) : (
                  <span key={idx}>{seg.text}</span>
                ),
              )}
            </div>
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>Verified Citations ({response.citations.length})</h3>
            {response.citations.length === 0 ? (
              <p style={{ color: '#64748b', marginBottom: 0 }}>
                No verified citations attached to this response.
              </p>
            ) : (
              response.citations.map((cit) => (
                <div
                  key={`${cit.sourceIndex}-${cit.chunkId}`}
                  id={`citation-card-${cit.sourceIndex}`}
                  className={`citation-card ${highlightedCitation === cit.sourceIndex ? 'highlighted' : ''}`}
                >
                  <div
                    style={{
                      display: 'flex',
                      gap: '0.5rem',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                    }}
                  >
                    <span className="citation-pill">[{cit.sourceIndex}]</span>
                    <button
                      type="button"
                      className="btn-link"
                      style={{ fontSize: '1rem', fontWeight: 700 }}
                      onClick={() => onSelectDocument(cit.documentId)}
                    >
                      {cit.title}
                    </button>
                    <span className="badge">{cit.site}</span>
                    <span className="badge">v{cit.documentVersion}</span>
                  </div>
                  <div style={{ fontSize: '0.8rem', margin: '0.25rem 0' }}>
                    <a href={cit.sourceUrl} target="_blank" rel="noreferrer">
                      {cit.sourceUrl}
                    </a>
                  </div>
                  <p style={{ margin: '0.35rem 0 0', fontSize: '0.9rem', color: '#334155' }}>
                    {cit.snippet}
                  </p>
                </div>
              ))
            )}
          </div>

          {response.mode === 'graph' && (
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
                  <h3 style={{ margin: 0 }}>Traversed Knowledge Subgraph</h3>
                  <div style={{ fontSize: '0.85rem', color: '#64748b' }}>
                    {response.subgraph.nodes.length} nodes · {response.subgraph.edges.length} edges
                    · depth {response.subgraph.depth}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => onOpenSubgraph(response.subgraph)}
                >
                  Open in Graph Explorer
                </button>
              </div>

              <CytoscapeCanvas
                subgraph={response.subgraph}
                layout="cose"
                height={360}
                selectedNodeId={previewNode?.id ?? null}
                selectedEdgeId={previewEdge?.id ?? null}
                onSelectNode={(n) => {
                  setPreviewNode(n);
                  setPreviewEdge(null);
                }}
                onSelectEdge={(e) => {
                  setPreviewEdge(e);
                  setPreviewNode(null);
                }}
                onClearSelection={() => {
                  setPreviewNode(null);
                  setPreviewEdge(null);
                }}
              />

              {previewNode && (
                <div className="evidence-card" style={{ marginTop: '0.75rem' }}>
                  <strong>
                    {previewNode.type}: {previewNode.name}
                  </strong>{' '}
                  <code>{previewNode.key}</code>
                </div>
              )}

              {previewEdge && (
                <div className="evidence-card" style={{ marginTop: '0.75rem' }}>
                  <strong>{previewEdge.type}</strong> (hop {previewEdge.hop}) —{' '}
                  {previewEdge.evidence[0]?.span ?? 'No span'}
                </div>
              )}
            </div>
          )}

          <div className="card">
            <details>
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                Retrieved Context Chunks ({response.retrievedChunks.length})
              </summary>
              <div style={{ marginTop: '0.75rem' }}>
                {response.retrievedChunks.map((chunk, idx) => (
                  <div key={chunk.id} className="citation-card">
                    <div
                      style={{
                        display: 'flex',
                        gap: '0.45rem',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                      }}
                    >
                      <span className="badge">#{idx + 1}</span>
                      <button
                        type="button"
                        className="btn-link"
                        style={{ fontWeight: 600 }}
                        onClick={() => onSelectDocument(chunk.documentId)}
                      >
                        {chunk.title}
                      </button>
                      <span className="badge">{chunk.site}</span>
                      <span className="badge">RRF {chunk.rrfScore.toFixed(4)}</span>
                      {chunk.keywordRank !== null && (
                        <span className="badge">KW #{chunk.keywordRank}</span>
                      )}
                      {chunk.vectorRank !== null && (
                        <span className="badge">Vec #{chunk.vectorRank}</span>
                      )}
                      {chunk.rerankScore !== null && (
                        <span className="badge badge-ok">
                          Rerank {chunk.rerankScore.toFixed(2)}
                        </span>
                      )}
                    </div>
                    {chunk.headingPath.length > 0 && (
                      <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '0.25rem' }}>
                        {chunk.headingPath.join(' › ')}
                      </div>
                    )}
                    <p style={{ margin: '0.35rem 0 0', fontSize: '0.88rem' }}>{chunk.snippet}</p>
                  </div>
                ))}
              </div>
            </details>
          </div>
        </>
      )}
    </div>
  );
}
