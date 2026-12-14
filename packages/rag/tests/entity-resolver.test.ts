import { describe, expect, it } from 'vitest';
import {
  canonicalizeEntity,
  findCompatiblePersonMatch,
  type PersonCandidateNode,
} from '../src/index.js';

describe('canonicalizeEntity (Tier 1)', () => {
  it('normalizes Author life dates, honorifics, and Last, First into one canonical key', () => {
    const a1 = canonicalizeEntity('Author', 'Alexandre Dumas (1802 - 1870)');
    const a2 = canonicalizeEntity('Author', 'Prof. Alexandre Dumas');
    const a3 = canonicalizeEntity('Author', 'Dumas, Alexandre');
    const a4 = canonicalizeEntity('Author', 'Alexandre Dumas');

    expect(Object.isFrozen(a1)).toBe(true);
    expect(a1.key).toBe('author:alexandre-dumas');
    expect(a2.key).toBe('author:alexandre-dumas');
    expect(a3.key).toBe('author:alexandre-dumas');
    expect(a4.key).toBe('author:alexandre-dumas');

    expect(a1.canonicalName).toBe('Alexandre Dumas');
    expect(a3.canonicalName).toBe('Alexandre Dumas');
    expect(a1.mergeRule).toBe('strip_life_dates');
    expect(a2.mergeRule).toBe('strip_honorific');
    expect(a3.mergeRule).toBe('flip_last_first');
    expect(a4.mergeRule).toBeNull();
  });

  it('normalizes Book titles across LibriVox and Standard Ebooks while keeping commas in series titles', () => {
    const b1 = canonicalizeEntity('Book', 'The Count of Monte Cristo (Version 4 Dramatic Reading)');
    const b2 = canonicalizeEntity(
      'Book',
      'The Count of Monte Cristo, by Alexandre Dumas - Free ebook download - Standard Ebooks',
    );
    expect(b1.key).toBe('book:the-count-of-monte-cristo');
    expect(b2.key).toBe('book:the-count-of-monte-cristo');
    expect(b1.canonicalName).toBe('The Count of Monte Cristo');
    expect(b2.canonicalName).toBe('The Count of Monte Cristo');

    const volBook = canonicalizeEntity('Book', 'Outcast, Vol. 1');
    expect(volBook.canonicalName).toBe('Outcast, Vol. 1');
    expect(volBook.key).toBe('book:outcast-vol-1');
  });

  it('normalizes Genre, Series, and Site names consistently', () => {
    expect(canonicalizeEntity('Genre', 'Sci-Fi').key).toBe('genre:science-fiction');
    expect(canonicalizeEntity('Genre', 'Dramatic Readings').key).toBe('genre:drama');
    expect(canonicalizeEntity('Genre', 'Fiction -- Romance').key).toBe('genre:fiction-romance');
    expect(canonicalizeEntity('Series', 'The Barsetshire Series').key).toBe(
      'series:the-barsetshire',
    );
    expect(canonicalizeEntity('Series', 'Foundation Trilogy').key).toBe('series:foundation');
    expect(canonicalizeEntity('Site', 'StandardEbooks').key).toBe('site:standardebooks');
  });
});

describe('findCompatiblePersonMatch (Tier 2)', () => {
  const existing: readonly PersonCandidateNode[] = [
    { id: '10', type: 'Author', key: 'author:jane-austen', name: 'Jane Austen' },
    { id: '11', type: 'Author', key: 'author:john-smith', name: 'John Smith' },
    { id: '12', type: 'Author', key: 'author:jane-smith', name: 'Jane Smith' },
  ];

  it('matches abbreviated initial + surname cleanly in both directions', () => {
    const drInitial = canonicalizeEntity('Author', 'Dr. J. Austen');
    const match1 = findCompatiblePersonMatch(drInitial, existing);
    expect(match1).not.toBeNull();
    expect(match1?.targetNode.id).toBe('10');
    expect(match1?.ruleName).toBe('compatible_initial_surname');
    expect(match1?.confidence).toBe(0.85);

    const fullFromInitial = canonicalizeEntity('Author', 'Jane Austen');
    const match2 = findCompatiblePersonMatch(fullFromInitial, [
      { id: '20', type: 'Author', key: 'author:j-austen', name: 'J. Austen' },
    ]);
    expect(match2?.targetNode.id).toBe('20');
  });

  it('refuses mismatched full names and ambiguous surname+initial collisions', () => {
    const johnAusten = canonicalizeEntity('Author', 'John Austen');
    expect(findCompatiblePersonMatch(johnAusten, existing)).toBeNull();

    const jSmith = canonicalizeEntity('Author', 'J. Smith');
    expect(findCompatiblePersonMatch(jSmith, existing)).toBeNull();
  });
});
