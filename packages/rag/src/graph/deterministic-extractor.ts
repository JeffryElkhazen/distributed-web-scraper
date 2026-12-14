import {
  validateKgExtractionPayload,
  type KgExtractedEdge,
  type KgExtractedNode,
  type KgExtractionPayload,
} from './ontology.js';

export interface DeterministicKgDocumentInput {
  readonly site: string;
  readonly sourceUrl: string;
  readonly title: string;
  readonly siteFields: Readonly<Record<string, unknown>>;
}

const SKIPPED_READERS = new Set(['group', 'unknown', 'various']);
const SKIPPED_SUBJECTS = new Set([
  'this ebook’s source code at github',
  "this ebook's source code at github",
  'this book at wikipedia',
]);

function isListingOrFeedPage(doc: DeterministicKgDocumentInput): boolean {
  const lowerTitle = doc.title.trim().toLowerCase();
  if (lowerTitle === 'all products' || doc.sourceUrl.includes('/catalogue/page-')) {
    return true;
  }
  if (doc.site === 'books-toscrape' && !doc.siteFields['upc']) {
    return true;
  }
  if (doc.site === 'standardebooks') {
    if (
      doc.sourceUrl.endsWith('/ebooks') ||
      doc.sourceUrl.includes('/ebooks?page=') ||
      doc.sourceUrl.includes('/feeds') ||
      doc.sourceUrl.includes('/downloads')
    ) {
      return true;
    }
  }
  if (doc.site === 'librivox' && doc.sourceUrl.includes('/search?')) {
    return true;
  }
  return false;
}

function parseGenreList(raw: unknown): readonly string[] {
  const items: string[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const s = String(item).trim();
      if (s) {
        items.push(s);
      }
    }
  } else if (typeof raw === 'string') {
    for (const part of raw.split(/[,;]/)) {
      const s = part.trim();
      if (s) {
        items.push(s);
      }
    }
  }

  return items.filter((g) => {
    const lower = g.toLowerCase();
    if (SKIPPED_SUBJECTS.has(lower)) {
      return false;
    }
    if (/^published\s+\d{4}/i.test(lower)) {
      return false;
    }
    return lower.length > 0;
  });
}

function pickDefinedProps(entries: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Deterministically converts Phase 1's already-parsed `siteFields` into validated
 * Knowledge Graph nodes and edges with zero LLM cost.
 */
export function extractDeterministicKgFromDocument(
  doc: DeterministicKgDocumentInput,
): KgExtractionPayload {
  if (isListingOrFeedPage(doc)) {
    return Object.freeze({
      nodes: Object.freeze([]),
      edges: Object.freeze([]),
    });
  }

  const nodes: KgExtractedNode[] = [];
  const edges: KgExtractedEdge[] = [];

  const bookProps = pickDefinedProps({
    language: doc.siteFields['language'],
    wordCount: doc.siteFields['wordCount'],
    readingTime: doc.siteFields['readingTime'],
    runtime: doc.siteFields['runtime'],
    price: doc.siteFields['price'],
    currency: doc.siteFields['currency'],
    rating: doc.siteFields['rating'],
    upc: doc.siteFields['upc'],
  });

  nodes.push(
    Object.freeze({
      type: 'Book',
      name: doc.title,
      props: Object.freeze(bookProps),
      span: `title: ${doc.title}`,
    }),
  );

  nodes.push(
    Object.freeze({
      type: 'Site',
      name: doc.site,
      props: Object.freeze({}),
      span: `site: ${doc.site}`,
    }),
  );

  const pubProps = pickDefinedProps({
    price: doc.siteFields['price'],
    wordCount: doc.siteFields['wordCount'],
    runtime: doc.siteFields['runtime'],
  });

  edges.push(
    Object.freeze({
      type: 'PUBLISHED_ON',
      from: Object.freeze({ type: 'Book', name: doc.title }),
      to: Object.freeze({ type: 'Site', name: doc.site }),
      props: Object.freeze(pubProps),
      span: `${doc.title} published on ${doc.site}`,
    }),
  );

  const authorRaw = doc.siteFields['author'];
  if (typeof authorRaw === 'string' && authorRaw.trim()) {
    const authorName = authorRaw.trim();
    nodes.push(
      Object.freeze({
        type: 'Author',
        name: authorName,
        props: Object.freeze({}),
        span: `author: ${authorName}`,
      }),
    );
    edges.push(
      Object.freeze({
        type: 'WROTE',
        from: Object.freeze({ type: 'Author', name: authorName }),
        to: Object.freeze({ type: 'Book', name: doc.title }),
        props: Object.freeze({ role: 'author' }),
        span: `author: ${authorName}`,
      }),
    );
  }

  const readersRaw = doc.siteFields['readers'];
  if (Array.isArray(readersRaw)) {
    const chapterCount =
      typeof doc.siteFields['chapterCount'] === 'number'
        ? doc.siteFields['chapterCount']
        : undefined;
    for (const entry of readersRaw) {
      const readerName = String(entry).trim();
      if (!readerName || SKIPPED_READERS.has(readerName.toLowerCase())) {
        continue;
      }
      nodes.push(
        Object.freeze({
          type: 'Narrator',
          name: readerName,
          props: Object.freeze({}),
          span: `readers: ${readerName}`,
        }),
      );
      edges.push(
        Object.freeze({
          type: 'NARRATED',
          from: Object.freeze({ type: 'Narrator', name: readerName }),
          to: Object.freeze({ type: 'Book', name: doc.title }),
          props: Object.freeze(chapterCount !== undefined ? { chapterCount } : {}),
          span: `readers: ${readerName}`,
        }),
      );
    }
  }

  const genreRaw =
    doc.siteFields['genre'] ?? doc.siteFields['subjects'] ?? doc.siteFields['category'];
  const genres = parseGenreList(genreRaw);
  for (const genre of genres) {
    nodes.push(
      Object.freeze({
        type: 'Genre',
        name: genre,
        props: Object.freeze({}),
        span: `genre/subject: ${genre}`,
      }),
    );
    edges.push(
      Object.freeze({
        type: 'IN_GENRE',
        from: Object.freeze({ type: 'Book', name: doc.title }),
        to: Object.freeze({ type: 'Genre', name: genre }),
        props: Object.freeze({}),
        span: `genre/subject: ${genre}`,
      }),
    );
  }

  const validated = validateKgExtractionPayload({ nodes, edges });
  if (!validated.ok) {
    throw new Error(`Deterministic KG payload failed validation: ${validated.reasons.join('; ')}`);
  }
  return validated.data;
}
