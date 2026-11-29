import type { MutableBook } from './state.js';

const CATEGORIES = ['Classic Fiction', 'Science', 'History', 'Poetry', 'Philosophy'] as const;

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderRobotsTxt(): string {
  return ['User-agent: *', 'Allow: /', 'Disallow: /disallowed'].join('\n') + '\n';
}

export function renderCatalogPage(input: {
  readonly page: number;
  readonly pageSize: number;
  readonly totalBooks: number;
  readonly delayMs: number;
}): string {
  const startId = (input.page - 1) * input.pageSize + 1;
  const endId = Math.min(input.totalBooks, input.page * input.pageSize);
  const totalPages = Math.ceil(input.totalBooks / input.pageSize);
  const delayQuery = input.delayMs > 0 ? `?delayMs=${input.delayMs}` : '';

  const items: string[] = [];
  for (let id = startId; id <= endId; id++) {
    const padded = String(id).padStart(4, '0');
    items.push(`<li><a href="/books/${id}${delayQuery}">Benchmark Book #${padded}</a></li>`);
  }

  const nextLink =
    input.page < totalPages
      ? `<a class="next" href="/catalog?page=${input.page + 1}${input.delayMs > 0 ? `&delayMs=${input.delayMs}` : ''}">Next Page</a>`
      : '';

  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Benchmark Catalog — Page ${input.page}</title></head>
  <body>
    <header><nav><a href="/catalog?page=1">Catalog</a></nav></header>
    <main>
      <h1>Benchmark Book Catalog (Page ${input.page} of ${totalPages})</h1>
      <p>Deterministic catalog of ${input.totalBooks} books for distributed worker scaling benchmarks.</p>
      <ul>${items.join('\n')}</ul>
      ${nextLink}
    </main>
    <footer><p>Local Test Server</p></footer>
  </body>
</html>`;
}

export function renderBenchmarkBookPage(id: number): string {
  const padded = String(id).padStart(4, '0');
  const category = CATEGORIES[id % CATEGORIES.length] ?? 'Classic Fiction';
  const price = (10 + (id % 40) + 0.99).toFixed(2);
  const rating = (id % 5) + 1;

  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Benchmark Book #${padded}</title></head>
  <body>
    <main>
      <article>
        <h1>Benchmark Book #${padded}</h1>
        <p>Detailed summary for Benchmark Book #${padded} in the ${escapeHtml(category)} collection.</p>
        <h2>Book Metadata</h2>
        <table>
          <thead>
            <tr><th>Attribute</th><th>Value</th></tr>
          </thead>
          <tbody>
            <tr><th>Code</th><td>BOOK-${padded}</td></tr>
            <tr><th>Category</th><td>${escapeHtml(category)}</td></tr>
            <tr><th>Price</th><td>$${price}</td></tr>
            <tr><th>Rating</th><td>${rating} / 5</td></tr>
          </tbody>
        </table>
        <a href="/catalog?page=${Math.ceil(id / 20)}">Back to Catalog</a>
      </article>
    </main>
  </body>
</html>`;
}

export function renderMutableIndexPage(books: readonly MutableBook[]): string {
  const items = books.map(
    (book) =>
      `<li><a href="/mutable/${encodeURIComponent(book.slug)}">${escapeHtml(book.title)} (v${book.version})</a></li>`,
  );

  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Mutable Books Index</title></head>
  <body>
    <main>
      <h1>Mutable Books for Incremental Re-Crawl Demo</h1>
      <p>Edit or remove these pages between crawls to verify version history and soft-removal.</p>
      <ul>${items.join('\n')}</ul>
    </main>
  </body>
</html>`;
}

export function renderMutableBookPage(book: MutableBook): string {
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>${escapeHtml(book.title)}</title></head>
  <body>
    <main>
      <article>
        <h1>${escapeHtml(book.title)}</h1>
        <p>${escapeHtml(book.description)}</p>
        <table>
          <thead><tr><th>Field</th><th>Value</th></tr></thead>
          <tbody>
            <tr><th>Author</th><td>${escapeHtml(book.author)}</td></tr>
            <tr><th>Price</th><td>${escapeHtml(book.price)}</td></tr>
            <tr><th>Edition</th><td>${book.version}</td></tr>
          </tbody>
        </table>
        <a href="/mutable">All Mutable Books</a>
      </article>
    </main>
  </body>
</html>`;
}
