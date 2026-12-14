import { describe, expect, it } from 'vitest';
import {
  ALLOWED_EDGE_PAIRS,
  KG_EDGE_TYPES,
  KG_NODE_TYPES,
  isAllowedEdgePair,
  validateKgExtractionPayload,
} from '../src/index.js';

describe('Books & Literature ontology contract', () => {
  it('defines 6 fixed node types (within 4-8) and 8 fixed edge types (within 5-10)', () => {
    expect(KG_NODE_TYPES).toHaveLength(6);
    expect(KG_EDGE_TYPES).toHaveLength(8);
    expect(Object.isFrozen(KG_NODE_TYPES)).toBe(true);
    expect(Object.isFrozen(KG_EDGE_TYPES)).toBe(true);
    expect(Object.isFrozen(ALLOWED_EDGE_PAIRS)).toBe(true);
  });

  it('validates allowed (edgeType, srcType, dstType) triples strictly', () => {
    expect(isAllowedEdgePair('WROTE', 'Author', 'Book')).toBe(true);
    expect(isAllowedEdgePair('NARRATED', 'Narrator', 'Book')).toBe(true);
    expect(isAllowedEdgePair('IN_GENRE', 'Book', 'Genre')).toBe(true);
    expect(isAllowedEdgePair('MENTIONS', 'Book', 'Book')).toBe(true);
    expect(isAllowedEdgePair('MENTIONS', 'Book', 'Author')).toBe(true);
    expect(isAllowedEdgePair('LINKS_TO', 'Book', 'Book')).toBe(true);

    // Reversed or disallowed pairs are rejected
    expect(isAllowedEdgePair('WROTE', 'Book', 'Author')).toBe(false);
    expect(isAllowedEdgePair('NARRATED', 'Author', 'Genre')).toBe(false);
    expect(isAllowedEdgePair('IN_SERIES', 'Author', 'Series')).toBe(false);
  });

  it('validates extracted JSON payloads and rejects free-form relations or invalid node pairs', () => {
    const valid = validateKgExtractionPayload({
      nodes: [
        { type: 'Author', name: 'Jane Austen', span: 'by Jane Austen' },
        { type: 'Book', name: 'Pride and Prejudice', span: 'Pride and Prejudice' },
        { type: 'Genre', name: 'Romance', span: 'Genre: Romance' },
      ],
      edges: [
        {
          type: 'WROTE',
          from: { type: 'Author', name: 'Jane Austen' },
          to: { type: 'Book', name: 'Pride and Prejudice' },
          props: { role: 'author' },
          span: 'Pride and Prejudice, by Jane Austen',
        },
        {
          type: 'IN_GENRE',
          from: { type: 'Book', name: 'Pride and Prejudice' },
          to: { type: 'Genre', name: 'Romance' },
          span: 'Genre(s): Romance',
        },
      ],
    });

    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(Object.isFrozen(valid.data)).toBe(true);
      expect(valid.data.nodes).toHaveLength(3);
      expect(valid.data.edges).toHaveLength(2);
    }

    const freeForm = validateKgExtractionPayload({
      nodes: [],
      edges: [
        {
          type: 'IS_FRIENDS_WITH',
          from: { type: 'Author', name: 'Jane Austen' },
          to: { type: 'Author', name: 'Mary Shelley' },
          span: 'friends',
        },
      ],
    });
    expect(freeForm.ok).toBe(false);

    const wrongDirection = validateKgExtractionPayload({
      nodes: [],
      edges: [
        {
          type: 'WROTE',
          from: { type: 'Book', name: 'Pride and Prejudice' },
          to: { type: 'Author', name: 'Jane Austen' },
          span: 'Pride and Prejudice by Jane Austen',
        },
      ],
    });
    expect(wrongDirection.ok).toBe(false);
    if (!wrongDirection.ok) {
      expect(wrongDirection.reasons.join(' ')).toContain('WROTE');
    }
  });
});
