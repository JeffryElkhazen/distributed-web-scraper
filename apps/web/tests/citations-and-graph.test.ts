import { describe, expect, it } from 'vitest';
import type { GraphSubgraph } from '../src/api/phase2-types.js';
import { formatCacheHitRate, formatUsd, parseCitedAnswer } from '../src/utils/citations.js';
import {
  buildCytoscapeStylesheet,
  getCytoscapeLayoutOptions,
  KG_NODE_COLORS,
  KG_NODE_SHAPES,
  KG_NODE_TYPES,
  mergeSubgraphs,
  subgraphToCytoscapeElements,
} from '../src/utils/graph-adapter.js';

describe('parseCitedAnswer and telemetry formatters', () => {
  it('splits valid inline [N] citations while leaving unknown tokens and HTML inert', () => {
    const valid = new Set([1, 2]);
    const segments = parseCitedAnswer(
      '<script>alert(1)</script> Jane Austen wrote Pride and Prejudice [1], narrated in LibriVox [2][99] [sic].',
      valid,
    );

    expect(segments).toEqual([
      {
        type: 'text',
        text: '<script>alert(1)</script> Jane Austen wrote Pride and Prejudice ',
      },
      { type: 'citation', sourceIndex: 1, raw: '[1]' },
      { type: 'text', text: ', narrated in LibriVox ' },
      { type: 'citation', sourceIndex: 2, raw: '[2]' },
      { type: 'text', text: '[99] [sic].' },
    ]);
  });

  it('handles empty answers and consecutive or repeated citations cleanly', () => {
    expect(parseCitedAnswer('', new Set([1]))).toEqual([]);
    expect(parseCitedAnswer('[1] and [1]', new Set([1]))).toEqual([
      { type: 'citation', sourceIndex: 1, raw: '[1]' },
      { type: 'text', text: ' and ' },
      { type: 'citation', sourceIndex: 1, raw: '[1]' },
    ]);
  });

  it('formats USD values and cache hit rates safely', () => {
    expect(formatUsd(0)).toBe('$0.0000');
    expect(formatUsd(0.01234)).toBe('$0.0123');
    expect(formatUsd(12.5)).toBe('$12.5000');

    expect(formatCacheHitRate(0, 0)).toBe('0.0%');
    expect(formatCacheHitRate(3, 4)).toBe('75.0%');
  });
});

describe('graph-adapter (Cytoscape.js mapping and immutable subgraph merge)', () => {
  const sampleSubgraph: GraphSubgraph = {
    seedNodeIds: ['1'],
    depth: 2,
    nodes: [
      { id: '1', type: 'Author', key: 'jane austen', name: 'Jane Austen', props: { era: '19c' } },
      { id: '2', type: 'Book', key: 'emma', name: 'Emma', props: {} },
      { id: '3', type: 'Narrator', key: 'karen savage', name: 'Karen Savage', props: {} },
      { id: '4', type: 'Genre', key: 'fiction', name: 'Fiction', props: {} },
      { id: '5', type: 'Series', key: 'classics', name: 'Classics', props: {} },
      { id: '6', type: 'Site', key: 'librivox', name: 'LibriVox', props: {} },
    ],
    edges: [
      {
        id: 'e1',
        type: 'WROTE',
        srcId: '1',
        dstId: '2',
        props: {},
        hop: 1,
        evidence: [
          {
            documentId: 'doc-1',
            documentVersion: 1,
            chunkId: 'chunk-1',
            sourceUrl: 'https://standardebooks.org/ebooks/jane-austen/emma',
            span: 'Emma by Jane Austen',
          },
        ],
      },
      {
        id: 'e2',
        type: 'LINKS_TO',
        srcId: '2',
        dstId: '6',
        props: {},
        hop: 2,
        evidence: [
          {
            documentId: 'doc-1',
            documentVersion: 1,
            chunkId: null,
            sourceUrl: 'https://librivox.org/emma',
            span: 'Link to LibriVox',
          },
        ],
      },
      {
        id: 'e-dangling',
        type: 'MENTIONS',
        srcId: '2',
        dstId: 'missing-999',
        props: {},
        hop: 2,
        evidence: [],
      },
    ],
  };

  it('maps all 6 ontology node types, marks seeds, styles LINKS_TO, and drops dangling edges', () => {
    expect(KG_NODE_TYPES).toEqual(['Book', 'Author', 'Narrator', 'Genre', 'Series', 'Site']);
    for (const nodeType of KG_NODE_TYPES) {
      expect(KG_NODE_COLORS[nodeType]).toMatch(/^#[0-9a-f]{6}$/i);
      expect(typeof KG_NODE_SHAPES[nodeType]).toBe('string');
    }

    const elements = subgraphToCytoscapeElements(sampleSubgraph);
    // 6 nodes + 2 valid edges (dangling edge filtered out)
    expect(elements).toHaveLength(8);

    const authorNode = elements.find((el) => el.data.id === '1');
    expect(authorNode?.data).toMatchObject({
      id: '1',
      label: 'Jane Austen',
      nodeType: 'Author',
      color: KG_NODE_COLORS.Author,
      shape: KG_NODE_SHAPES.Author,
      isSeed: true,
    });

    const bookNode = elements.find((el) => el.data.id === '2');
    expect(bookNode?.data['isSeed']).toBe(false);

    const linkEdge = elements.find((el) => el.data.id === 'edge:e2');
    expect(linkEdge?.data).toMatchObject({
      id: 'edge:e2',
      edgeId: 'e2',
      source: '2',
      target: '6',
      label: 'LINKS_TO',
      hop: 2,
      isLinkEdge: true,
      evidenceCount: 1,
    });

    expect(elements.some((el) => el.data.id === 'edge:e-dangling')).toBe(false);
  });

  it('merges subgraphs immutably while deduplicating nodes, edges, seeds, and evidence', () => {
    const base: GraphSubgraph = {
      seedNodeIds: ['1'],
      depth: 1,
      nodes: [
        { id: '1', type: 'Author', key: 'jane austen', name: 'Jane Austen', props: {} },
        { id: '2', type: 'Book', key: 'emma', name: 'Emma', props: {} },
      ],
      edges: [
        {
          id: 'e1',
          type: 'WROTE',
          srcId: '1',
          dstId: '2',
          props: {},
          hop: 2,
          evidence: [
            {
              documentId: 'doc-1',
              documentVersion: 1,
              chunkId: 'chunk-1',
              sourceUrl: 'https://standardebooks.org/emma',
              span: 'Emma by Jane Austen',
            },
          ],
        },
      ],
    };

    const incoming: GraphSubgraph = {
      seedNodeIds: ['2'],
      depth: 2,
      nodes: [
        { id: '2', type: 'Book', key: 'emma', name: 'Emma', props: { year: 1815 } },
        { id: '3', type: 'Narrator', key: 'karen savage', name: 'Karen Savage', props: {} },
      ],
      edges: [
        {
          id: 'e1',
          type: 'WROTE',
          srcId: '1',
          dstId: '2',
          props: {},
          hop: 1,
          evidence: [
            {
              documentId: 'doc-1',
              documentVersion: 1,
              chunkId: 'chunk-1',
              sourceUrl: 'https://standardebooks.org/emma',
              span: 'Emma by Jane Austen',
            },
            {
              documentId: 'doc-2',
              documentVersion: 1,
              chunkId: 'chunk-9',
              sourceUrl: 'https://librivox.org/emma',
              span: 'Written by Jane Austen',
            },
          ],
        },
        {
          id: 'e3',
          type: 'NARRATED',
          srcId: '3',
          dstId: '2',
          props: {},
          hop: 1,
          evidence: [],
        },
      ],
    };

    const merged = mergeSubgraphs(base, incoming);

    expect(merged.seedNodeIds).toEqual(['1', '2']);
    expect(merged.depth).toBe(2);
    expect(merged.nodes).toHaveLength(3);
    expect(merged.nodes.find((n) => n.id === '2')?.props).toEqual({ year: 1815 });
    expect(merged.edges).toHaveLength(2);

    const mergedE1 = merged.edges.find((e) => e.id === 'e1');
    expect(mergedE1?.hop).toBe(1);
    expect(mergedE1?.evidence).toHaveLength(2);

    // Originals remain untouched
    expect(base.nodes).toHaveLength(2);
    expect(base.edges[0]?.evidence).toHaveLength(1);
    expect(incoming.nodes).toHaveLength(2);
  });

  it('builds valid Cytoscape stylesheet and layout options for all supported layouts', () => {
    const stylesheet = buildCytoscapeStylesheet();
    expect(stylesheet.length).toBeGreaterThanOrEqual(5);
    expect(stylesheet.some((s) => s.selector.includes('isLinkEdge'))).toBe(true);

    expect(getCytoscapeLayoutOptions('cose').name).toBe('cose');
    expect(getCytoscapeLayoutOptions('breadthfirst').name).toBe('breadthfirst');
    expect(getCytoscapeLayoutOptions('circle').name).toBe('circle');
    expect(getCytoscapeLayoutOptions('grid').name).toBe('grid');
  });
});
