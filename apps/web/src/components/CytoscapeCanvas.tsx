import { useEffect, useRef } from 'react';
import cytoscape, { type Core } from 'cytoscape';
import type { GraphSubgraph, GraphSubgraphEdge, GraphSubgraphNode } from '../api/phase2-types.js';
import {
  buildCytoscapeStylesheet,
  getCytoscapeLayoutOptions,
  subgraphToCytoscapeElements,
  type GraphLayoutName,
} from '../utils/graph-adapter.js';

interface CytoscapeCanvasProps {
  readonly subgraph: GraphSubgraph;
  readonly layout: GraphLayoutName;
  readonly height?: number;
  readonly selectedNodeId?: string | null;
  readonly selectedEdgeId?: string | null;
  readonly onSelectNode?: (node: GraphSubgraphNode) => void;
  readonly onSelectEdge?: (edge: GraphSubgraphEdge) => void;
  readonly onClearSelection?: () => void;
}

export function CytoscapeCanvas({
  subgraph,
  layout,
  height = 480,
  selectedNodeId = null,
  selectedEdgeId = null,
  onSelectNode,
  onSelectEdge,
  onClearSelection,
}: CytoscapeCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<Core | null>(null);
  const subgraphRef = useRef<GraphSubgraph>(subgraph);
  const callbacksRef = useRef({ onSelectNode, onSelectEdge, onClearSelection });

  subgraphRef.current = subgraph;
  callbacksRef.current = { onSelectNode, onSelectEdge, onClearSelection };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const cy = cytoscape({
      container,
      elements: [],
      style: buildCytoscapeStylesheet(),
      wheelSensitivity: 0.2,
    });

    cy.on('tap', 'node', (event) => {
      const nodeId = String(event.target.id());
      const node = subgraphRef.current.nodes.find((n) => n.id === nodeId);
      if (node) {
        callbacksRef.current.onSelectNode?.(node);
      }
    });

    cy.on('tap', 'edge', (event) => {
      const edgeId = String(event.target.data('edgeId'));
      const edge = subgraphRef.current.edges.find((e) => e.id === edgeId);
      if (edge) {
        callbacksRef.current.onSelectEdge?.(edge);
      }
    });

    cy.on('tap', (event) => {
      if (event.target === cy) {
        callbacksRef.current.onClearSelection?.();
      }
    });

    cyRef.current = cy;

    return () => {
      cy.destroy();
      cyRef.current = null;
    };
  }, []);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) {
      return;
    }

    const elements = subgraphToCytoscapeElements(subgraph);
    cy.batch(() => {
      cy.elements().remove();
      if (elements.length > 0) {
        cy.add(elements);
      }
    });

    if (elements.length > 0) {
      const layoutRun = cy.layout(getCytoscapeLayoutOptions(layout));
      layoutRun.run();
      cy.fit(undefined, 28);
    }
  }, [subgraph, layout]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) {
      return;
    }

    cy.batch(() => {
      cy.elements().unselect();
      if (selectedNodeId) {
        cy.getElementById(selectedNodeId).select();
      }
      if (selectedEdgeId) {
        cy.getElementById(`edge:${selectedEdgeId}`).select();
      }
    });
  }, [selectedNodeId, selectedEdgeId, subgraph]);

  const handleFit = () => {
    cyRef.current?.fit(undefined, 28);
  };

  return (
    <div className="graph-canvas-wrap" style={{ height }}>
      <div
        ref={containerRef}
        className="graph-canvas"
        style={{ height }}
        aria-label="Interactive Knowledge Graph"
      />
      {subgraph.nodes.length > 0 ? (
        <button type="button" className="btn btn-secondary graph-fit-btn" onClick={handleFit}>
          Fit Graph
        </button>
      ) : (
        <div className="graph-empty-overlay">
          Search for an entity (Book, Author, Narrator, Genre, Series) or open a GraphRAG answer
          subgraph to inspect nodes and edges.
        </div>
      )}
    </div>
  );
}
