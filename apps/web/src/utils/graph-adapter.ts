import type { Css, ElementDefinition, LayoutOptions, StylesheetStyle } from 'cytoscape';
import type {
  GraphEdgeEvidence,
  GraphSubgraph,
  GraphSubgraphEdge,
  GraphSubgraphNode,
  KgNodeType,
} from '../api/phase2-types.js';

export type GraphLayoutName = 'cose' | 'breadthfirst' | 'circle' | 'grid';

export const KG_NODE_TYPES: readonly KgNodeType[] = [
  'Book',
  'Author',
  'Narrator',
  'Genre',
  'Series',
  'Site',
] as const;

export const KG_NODE_COLORS: Readonly<Record<KgNodeType, string>> = {
  Book: '#2563eb',
  Author: '#7c3aed',
  Narrator: '#0d9488',
  Genre: '#d97706',
  Series: '#db2777',
  Site: '#475569',
};

export const KG_NODE_SHAPES: Readonly<Record<KgNodeType, Css.NodeShape>> = {
  Book: 'round-rectangle',
  Author: 'ellipse',
  Narrator: 'hexagon',
  Genre: 'diamond',
  Series: 'pentagon',
  Site: 'rectangle',
};

/**
 * Maps a `GraphSubgraph` into Cytoscape `ElementDefinition[]`, dropping any dangling
 * edges whose endpoints are absent from `subgraph.nodes`.
 */
export function subgraphToCytoscapeElements(subgraph: GraphSubgraph): ElementDefinition[] {
  const seedSet = new Set(subgraph.seedNodeIds);
  const nodeIdSet = new Set(subgraph.nodes.map((node) => node.id));

  const nodeElements: ElementDefinition[] = subgraph.nodes.map((node) => ({
    group: 'nodes',
    data: {
      id: node.id,
      label: node.name,
      nodeType: node.type,
      color: KG_NODE_COLORS[node.type],
      shape: KG_NODE_SHAPES[node.type],
      isSeed: seedSet.has(node.id),
    },
  }));

  const edgeElements: ElementDefinition[] = subgraph.edges
    .filter((edge) => nodeIdSet.has(edge.srcId) && nodeIdSet.has(edge.dstId))
    .map((edge) => ({
      group: 'edges',
      data: {
        id: `edge:${edge.id}`,
        edgeId: edge.id,
        source: edge.srcId,
        target: edge.dstId,
        label: edge.type,
        hop: edge.hop,
        isLinkEdge: edge.type === 'LINKS_TO',
        evidenceCount: edge.evidence.length,
      },
    }));

  return [...nodeElements, ...edgeElements];
}

function evidenceDedupeKey(ev: GraphEdgeEvidence): string {
  return `${ev.documentId}|${ev.documentVersion}|${ev.chunkId ?? ''}|${ev.sourceUrl}|${ev.span}`;
}

function mergeEvidenceLists(
  existing: readonly GraphEdgeEvidence[],
  incoming: readonly GraphEdgeEvidence[],
): readonly GraphEdgeEvidence[] {
  const seen = new Set<string>();
  const combined: GraphEdgeEvidence[] = [];

  for (const ev of [...existing, ...incoming]) {
    const key = evidenceDedupeKey(ev);
    if (!seen.has(key)) {
      seen.add(key);
      combined.push(ev);
    }
  }

  return combined;
}

/**
 * Immutably merges an expanded neighborhood subgraph into an existing subgraph,
 * deduplicating nodes, edges, seed IDs, and edge provenance evidence.
 */
export function mergeSubgraphs(base: GraphSubgraph, incoming: GraphSubgraph): GraphSubgraph {
  const nodeMap = new Map<string, GraphSubgraphNode>();
  for (const node of base.nodes) {
    nodeMap.set(node.id, node);
  }
  for (const node of incoming.nodes) {
    const prev = nodeMap.get(node.id);
    if (!prev) {
      nodeMap.set(node.id, node);
    } else {
      nodeMap.set(node.id, {
        ...prev,
        ...node,
        props: { ...prev.props, ...node.props },
      });
    }
  }

  const edgeMap = new Map<string, GraphSubgraphEdge>();
  for (const edge of base.edges) {
    edgeMap.set(edge.id, edge);
  }
  for (const edge of incoming.edges) {
    const prev = edgeMap.get(edge.id);
    if (!prev) {
      edgeMap.set(edge.id, edge);
    } else {
      edgeMap.set(edge.id, {
        ...prev,
        ...edge,
        hop: Math.min(prev.hop, edge.hop),
        props: { ...prev.props, ...edge.props },
        evidence: mergeEvidenceLists(prev.evidence, edge.evidence),
      });
    }
  }

  const seedNodeIds = Array.from(new Set([...base.seedNodeIds, ...incoming.seedNodeIds]));

  return {
    seedNodeIds,
    depth: Math.max(base.depth, incoming.depth),
    nodes: Array.from(nodeMap.values()),
    edges: Array.from(edgeMap.values()),
  };
}

/**
 * Returns the Cytoscape.js stylesheet with distinct node shapes/colors, seed rings,
 * and dashed styling for `LINKS_TO` crawl edges.
 */
export function buildCytoscapeStylesheet(): StylesheetStyle[] {
  return [
    {
      selector: 'node',
      style: {
        'background-color': 'data(color)',
        shape: 'data(shape)' as unknown as Css.NodeShape,
        label: 'data(label)',
        color: '#0f172a',
        'font-size': 11,
        'font-weight': 'bold',
        'text-wrap': 'wrap',
        'text-max-width': '110px',
        'text-valign': 'bottom',
        'text-margin-y': 5,
        width: 34,
        height: 34,
        'border-width': 2,
        'border-color': '#ffffff',
      },
    },
    {
      selector: 'node[?isSeed]',
      style: {
        width: 42,
        height: 42,
        'border-width': 4,
        'border-color': '#0f172a',
      },
    },
    {
      selector: 'node:selected',
      style: {
        'border-width': 4,
        'border-color': '#f59e0b',
      },
    },
    {
      selector: 'edge',
      style: {
        width: 2,
        'line-color': '#94a3b8',
        'target-arrow-color': '#64748b',
        'target-arrow-shape': 'triangle',
        'curve-style': 'bezier',
        label: 'data(label)',
        'font-size': 9,
        color: '#475569',
        'text-background-color': '#ffffff',
        'text-background-opacity': 0.85,
        'text-background-padding': '2px',
        'text-rotation': 'autorotate',
      },
    },
    {
      selector: 'edge[?isLinkEdge]',
      style: {
        'line-style': 'dashed',
        'line-color': '#0ea5e9',
        'target-arrow-color': '#0284c7',
      },
    },
    {
      selector: 'edge:selected',
      style: {
        width: 3,
        'line-color': '#f59e0b',
        'target-arrow-color': '#d97706',
        color: '#92400e',
      },
    },
  ];
}

/**
 * Returns Cytoscape layout configuration for the requested graph layout mode.
 */
export function getCytoscapeLayoutOptions(layout: GraphLayoutName): LayoutOptions {
  if (layout === 'breadthfirst') {
    return {
      name: 'breadthfirst',
      directed: true,
      padding: 28,
      spacingFactor: 1.25,
      animate: false,
    };
  }
  if (layout === 'circle') {
    return {
      name: 'circle',
      padding: 28,
      animate: false,
    };
  }
  if (layout === 'grid') {
    return {
      name: 'grid',
      padding: 28,
      animate: false,
    };
  }
  return {
    name: 'cose',
    padding: 28,
    animate: false,
    nodeRepulsion: () => 8000,
    idealEdgeLength: () => 110,
  };
}
