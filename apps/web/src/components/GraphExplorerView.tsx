import { useEffect, useState, type FormEvent } from 'react';
import type {
  ApiClient,
  GraphSubgraph,
  GraphSubgraphEdge,
  GraphSubgraphNode,
  KgNodeType,
} from '../api/client.js';
import {
  KG_NODE_COLORS,
  KG_NODE_TYPES,
  mergeSubgraphs,
  type GraphLayoutName,
} from '../utils/graph-adapter.js';
import { CytoscapeCanvas } from './CytoscapeCanvas.js';

interface GraphExplorerViewProps {
  readonly client: ApiClient;
  readonly initialSubgraph: GraphSubgraph | null;
  readonly onSelectDocument: (documentId: string) => void;
}

const EMPTY_SUBGRAPH: GraphSubgraph = {
  seedNodeIds: [],
  depth: 2,
  nodes: [],
  edges: [],
};

export function GraphExplorerView({
  client,
  initialSubgraph,
  onSelectDocument,
}: GraphExplorerViewProps) {
  const [query, setQuery] = useState('');
  const [nodeType, setNodeType] = useState<KgNodeType | ''>('');
  const [depth, setDepth] = useState(2);
  const [includeLinkEdges, setIncludeLinkEdges] = useState(false);
  const [layout, setLayout] = useState<GraphLayoutName>('cose');

  const [candidates, setCandidates] = useState<readonly GraphSubgraphNode[]>([]);
  const [subgraph, setSubgraph] = useState<GraphSubgraph>(() => initialSubgraph ?? EMPTY_SUBGRAPH);
  const [selectedNode, setSelectedNode] = useState<GraphSubgraphNode | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<GraphSubgraphEdge | null>(null);

  const [searching, setSearching] = useState(false);
  const [loadingGraph, setLoadingGraph] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialSubgraph) {
      setSubgraph(initialSubgraph);
      setSelectedNode(null);
      setSelectedEdge(null);
      setError(null);
    }
  }, [initialSubgraph]);

  const handleSearchNodes = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      return;
    }

    setSearching(true);
    setError(null);
    try {
      const res = await client.searchGraphNodes(trimmed, nodeType || undefined, 25);
      setCandidates(res.items);
      if (res.items.length === 1 && res.items[0]) {
        await loadNodeNeighborhood(res.items[0].id, false);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to search knowledge graph nodes');
    } finally {
      setSearching(false);
    }
  };

  const loadNodeNeighborhood = async (nodeId: string, expandExisting: boolean) => {
    setLoadingGraph(true);
    setError(null);
    try {
      const next = await client.getGraphNeighbors(nodeId, {
        depth,
        includeLinkEdges,
        maxEdges: 80,
      });
      setSubgraph((prev) => (expandExisting ? mergeSubgraphs(prev, next) : next));
      const matchedNode = next.nodes.find((n) => n.id === nodeId) ?? null;
      setSelectedNode(matchedNode);
      setSelectedEdge(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load node neighborhood');
    } finally {
      setLoadingGraph(false);
    }
  };

  const nodeById = new Map(subgraph.nodes.map((n) => [n.id, n]));
  const srcNode = selectedEdge ? nodeById.get(selectedEdge.srcId) : undefined;
  const dstNode = selectedEdge ? nodeById.get(selectedEdge.dstId) : undefined;

  return (
    <div>
      {error && <div className="error-box">{error}</div>}

      <div className="card">
        <h2 style={{ marginTop: 0 }}>Knowledge Graph Explorer (Cytoscape.js)</h2>
        <form className="form-row" onSubmit={(e) => void handleSearchNodes(e)}>
          <div className="field" style={{ flex: 1, minWidth: 220 }}>
            <label htmlFor="kg-search-q">Search Entity (Name or Alias)</label>
            <input
              id="kg-search-q"
              type="search"
              placeholder="e.g. Jane Austen, Pride and Prejudice, Fiction..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="kg-node-type">Entity Type</label>
            <select
              id="kg-node-type"
              value={nodeType}
              onChange={(e) => setNodeType(e.target.value as KgNodeType | '')}
            >
              <option value="">All Types</option>
              {KG_NODE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="kg-depth">Traversal Depth</label>
            <select id="kg-depth" value={depth} onChange={(e) => setDepth(Number(e.target.value))}>
              <option value={1}>1 hop</option>
              <option value={2}>2 hops</option>
              <option value={3}>3 hops</option>
              <option value={4}>4 hops</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor="kg-layout">Layout</label>
            <select
              id="kg-layout"
              value={layout}
              onChange={(e) => setLayout(e.target.value as GraphLayoutName)}
            >
              <option value="cose">Force (CoSE)</option>
              <option value="breadthfirst">Hierarchy</option>
              <option value="circle">Circle</option>
              <option value="grid">Grid</option>
            </select>
          </div>

          <label className="checkbox-inline" htmlFor="kg-link-edges">
            <input
              id="kg-link-edges"
              type="checkbox"
              checked={includeLinkEdges}
              onChange={(e) => setIncludeLinkEdges(e.target.checked)}
            />
            Include page_links (LINKS_TO)
          </label>

          <button className="btn" type="submit" disabled={searching || loadingGraph}>
            {searching ? 'Searching...' : 'Find Nodes'}
          </button>
        </form>

        {candidates.length > 0 && (
          <div style={{ marginTop: '0.85rem' }}>
            <div style={{ fontSize: '0.82rem', color: '#475569', marginBottom: '0.35rem' }}>
              Matching Nodes ({candidates.length}) — click to explore neighborhood:
            </div>
            <div className="chip-row">
              {candidates.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  className="btn btn-outline chip-btn"
                  disabled={loadingGraph}
                  onClick={() => void loadNodeNeighborhood(node.id, false)}
                >
                  <span
                    className="legend-dot"
                    style={{ backgroundColor: KG_NODE_COLORS[node.type] }}
                  />
                  <strong>{node.type}:</strong> {node.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="graph-layout">
        <div className="card" style={{ marginBottom: 0 }}>
          <div className="graph-header-bar">
            <div className="graph-legend">
              {KG_NODE_TYPES.map((t) => (
                <span key={t} className="legend-item">
                  <span className="legend-dot" style={{ backgroundColor: KG_NODE_COLORS[t] }} />
                  {t}
                </span>
              ))}
              <span className="legend-item">
                <span className="legend-line-dashed" />
                LINKS_TO
              </span>
            </div>
            <span style={{ fontSize: '0.85rem', color: '#475569' }}>
              {subgraph.nodes.length} nodes · {subgraph.edges.length} edges · depth {subgraph.depth}
            </span>
          </div>

          <CytoscapeCanvas
            subgraph={subgraph}
            layout={layout}
            height={540}
            selectedNodeId={selectedNode?.id ?? null}
            selectedEdgeId={selectedEdge?.id ?? null}
            onSelectNode={(node) => {
              setSelectedNode(node);
              setSelectedEdge(null);
            }}
            onSelectEdge={(edge) => {
              setSelectedEdge(edge);
              setSelectedNode(null);
            }}
            onClearSelection={() => {
              setSelectedNode(null);
              setSelectedEdge(null);
            }}
          />
        </div>

        <aside className="card inspector-panel" style={{ marginBottom: 0 }}>
          <h3 style={{ marginTop: 0 }}>Graph Inspector</h3>

          {selectedNode && (
            <div>
              <div
                style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}
              >
                <span
                  className="badge"
                  style={{
                    backgroundColor: KG_NODE_COLORS[selectedNode.type],
                    color: '#ffffff',
                  }}
                >
                  {selectedNode.type}
                </span>
                <strong>{selectedNode.name}</strong>
              </div>
              <p style={{ fontSize: '0.8rem', color: '#64748b', margin: '0.4rem 0 0.75rem' }}>
                ID: <code>{selectedNode.id}</code> · Key: <code>{selectedNode.key}</code>
              </p>

              <div
                style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.9rem' }}
              >
                <button
                  type="button"
                  className="btn"
                  disabled={loadingGraph}
                  onClick={() => void loadNodeNeighborhood(selectedNode.id, true)}
                >
                  {loadingGraph ? 'Expanding...' : 'Expand Neighbors'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={loadingGraph}
                  onClick={() => void loadNodeNeighborhood(selectedNode.id, false)}
                >
                  Recenter
                </button>
              </div>

              {Object.keys(selectedNode.props).length > 0 && (
                <div>
                  <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '0.35rem' }}>
                    Properties
                  </div>
                  <pre className="raw-pre" style={{ maxHeight: 220 }}>
                    {JSON.stringify(selectedNode.props, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          )}

          {selectedEdge && (
            <div>
              <div
                style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}
              >
                <span className="badge badge-admin">{selectedEdge.type}</span>
                <span className="badge">hop {selectedEdge.hop}</span>
              </div>
              <p style={{ fontSize: '0.9rem', fontWeight: 600, margin: '0.5rem 0' }}>
                {srcNode ? `${srcNode.type}(${srcNode.name})` : selectedEdge.srcId} &rarr;{' '}
                {dstNode ? `${dstNode.type}(${dstNode.name})` : selectedEdge.dstId}
              </p>

              {Object.keys(selectedEdge.props).length > 0 && (
                <pre className="raw-pre" style={{ maxHeight: 140, marginBottom: '0.75rem' }}>
                  {JSON.stringify(selectedEdge.props, null, 2)}
                </pre>
              )}

              <h4 style={{ margin: '0.75rem 0 0.4rem', fontSize: '0.9rem' }}>
                Provenance Evidence ({selectedEdge.evidence.length})
              </h4>
              {selectedEdge.evidence.length === 0 ? (
                <p style={{ fontSize: '0.85rem', color: '#64748b' }}>
                  No provenance spans recorded for this edge.
                </p>
              ) : (
                selectedEdge.evidence.map((ev, idx) => (
                  <div key={idx} className="evidence-card">
                    <div
                      style={{
                        display: 'flex',
                        gap: '0.4rem',
                        alignItems: 'center',
                        marginBottom: '0.25rem',
                      }}
                    >
                      <span className="badge">v{ev.documentVersion}</span>
                      <button
                        type="button"
                        className="btn-link"
                        onClick={() => onSelectDocument(ev.documentId)}
                      >
                        Open Document
                      </button>
                    </div>
                    <div style={{ fontSize: '0.85rem', marginBottom: '0.25rem' }}>
                      &ldquo;{ev.span}&rdquo;
                    </div>
                    <a
                      href={ev.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{ fontSize: '0.78rem', wordBreak: 'break-all' }}
                    >
                      {ev.sourceUrl}
                    </a>
                  </div>
                ))
              )}
            </div>
          )}

          {!selectedNode && !selectedEdge && (
            <div style={{ fontSize: '0.88rem', color: '#475569' }}>
              <p style={{ marginTop: 0 }}>
                Click any <strong>node</strong> to inspect properties and expand its neighbors, or
                click any <strong>edge</strong> to view its provenance spans and source documents.
              </p>
              {subgraph.nodes.length > 0 && (
                <div>
                  <div style={{ fontWeight: 600, marginBottom: '0.4rem' }}>
                    Seed Nodes ({subgraph.seedNodeIds.length})
                  </div>
                  <div className="chip-row">
                    {subgraph.nodes
                      .filter((n) => subgraph.seedNodeIds.includes(n.id))
                      .map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          className="btn btn-outline chip-btn"
                          onClick={() => {
                            setSelectedNode(n);
                            setSelectedEdge(null);
                          }}
                        >
                          {n.type}: {n.name}
                        </button>
                      ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
