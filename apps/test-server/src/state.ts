export interface MutableBook {
  readonly slug: string;
  readonly title: string;
  readonly author: string;
  readonly price: string;
  readonly description: string;
  readonly version: number;
  readonly removed: boolean;
  readonly updatedAt: string;
  readonly etag: string;
}

function makeEtag(slug: string, version: number): string {
  return `"${slug}-v${version}"`;
}

function createInitialMutableBooks(): ReadonlyMap<string, MutableBook> {
  const now = new Date().toUTCString();
  const seeds: readonly Omit<MutableBook, 'etag' | 'updatedAt' | 'removed' | 'version'>[] = [
    {
      slug: 'book-1',
      title: 'Distributed Systems in Practice',
      author: 'Ada Lovelace',
      price: '$29.99',
      description: 'Edition 1: Practical guide to fault-tolerant queues and idempotent storage.',
    },
    {
      slug: 'book-2',
      title: 'Polite Web Crawling',
      author: 'Grace Hopper',
      price: '$24.50',
      description: 'Edition 1: Mastering robots.txt, rate limiting, and structured extraction.',
    },
    {
      slug: 'book-3',
      title: 'PostgreSQL Indexing Deep Dive',
      author: 'Alan Turing',
      price: '$34.00',
      description: 'Edition 1: GIN inverted indexes, tsvector ranking, and MVCC transactions.',
    },
  ];

  const entries = seeds.map((seed) => {
    const book: MutableBook = Object.freeze({
      ...seed,
      version: 1,
      removed: false,
      updatedAt: now,
      etag: makeEtag(seed.slug, 1),
    });
    return [seed.slug, book] as const;
  });

  return new Map(entries);
}

export class TestServerState {
  private failureCounts = new Map<string, number>();
  private mutableBooks: Map<string, MutableBook>;

  constructor() {
    this.mutableBooks = new Map(createInitialMutableBooks());
  }

  incrementFailureCount(key: string): number {
    const next = (this.failureCounts.get(key) ?? 0) + 1;
    this.failureCounts.set(key, next);
    return next;
  }

  reset(): void {
    this.failureCounts = new Map();
    this.mutableBooks = new Map(createInitialMutableBooks());
  }

  listActiveMutableBooks(): readonly MutableBook[] {
    return Object.freeze(Array.from(this.mutableBooks.values()).filter((book) => !book.removed));
  }

  getMutableBook(slug: string): MutableBook | undefined {
    return this.mutableBooks.get(slug);
  }

  bumpMutableBook(slug: string): MutableBook | null {
    const existing = this.mutableBooks.get(slug);
    if (!existing) {
      return null;
    }

    const nextVersion = existing.version + 1;
    const basePrice = Number(existing.price.replace(/[^0-9.]/g, '')) || 20;
    const updated: MutableBook = Object.freeze({
      ...existing,
      version: nextVersion,
      removed: false,
      price: `$${(basePrice + 2).toFixed(2)}`,
      description: `Edition ${nextVersion}: Revised content for incremental re-crawl versioning verification.`,
      updatedAt: new Date().toUTCString(),
      etag: makeEtag(slug, nextVersion),
    });

    this.mutableBooks.set(slug, updated);
    return updated;
  }

  setMutableBookRemoved(slug: string, removed: boolean): MutableBook | null {
    const existing = this.mutableBooks.get(slug);
    if (!existing) {
      return null;
    }
    const updated: MutableBook = Object.freeze({
      ...existing,
      removed,
      updatedAt: new Date().toUTCString(),
    });
    this.mutableBooks.set(slug, updated);
    return updated;
  }
}
