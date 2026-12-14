import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cleanHtmlDocument } from '../src/html-cleaner.js';
import { getSiteConfig, listSiteConfigs } from '../src/sites/registry.js';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

describe('Site adapters registry', () => {
  it('registers all 3 target sites plus test-server with correct fetch modes', () => {
    const configs = listSiteConfigs();
    expect(configs.map((c) => c.id)).toEqual([
      'books-toscrape',
      'librivox',
      'standardebooks',
      'test-server',
    ]);

    expect(getSiteConfig('books-toscrape').fetchMode).toBe('http');
    expect(getSiteConfig('librivox').fetchMode).toBe('playwright');
    expect(getSiteConfig('standardebooks').fetchMode).toBe('http');
    expect(getSiteConfig('test-server').fetchMode).toBe('http');
  });

  it('extracts structured Books to Scrape fields (price, rating, stock, UPC) from saved fixture', async () => {
    const html = await readFile(join(fixturesDir, 'book-page.html'), 'utf8');
    const site = getSiteConfig('books-toscrape');

    const cleaned = cleanHtmlDocument({
      html,
      url: 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html',
      site: site.id,
      extractSiteFields: site.extractSiteFields,
    });

    expect(cleaned.siteFields).toEqual({
      price: 51.77,
      currency: 'GBP',
      rating: 3,
      inStock: true,
      stockCount: 22,
      upc: 'a897fe39b1053632',
      category: 'Poetry',
    });

    expect(site.shouldFollowLink?.('https://books.toscrape.com/catalogue/page-2.html')).toBe(true);
    expect(site.shouldFollowLink?.('https://books.toscrape.com/media/cache/img.jpg')).toBe(false);
  });

  it('extracts LibriVox fields (author, runtime, language, genre, chapterCount) and skips MP3 links', async () => {
    const html = await readFile(join(fixturesDir, 'librivox-book.html'), 'utf8');
    const site = getSiteConfig('librivox');

    const cleaned = cleanHtmlDocument({
      html,
      url: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
      site: site.id,
      extractSiteFields: site.extractSiteFields,
    });

    expect(cleaned.siteFields).toEqual({
      author: 'Jane Austen (1775 - 1817)',
      runtime: '11:35:22',
      language: 'English',
      genre: 'Romance, Published 1800 -1900',
      chapterCount: 2,
      readers: ['Karen Savage'],
    });

    // Verifies LibriVox chapter table is preserved as a structured table block!
    const tableBlock = cleaned.blocks.find((b) => b.type === 'table');
    expect(tableBlock?.type).toBe('table');
    if (tableBlock?.type === 'table') {
      expect(tableBlock.headers).toEqual(['Section', 'Chapter', 'Reader', 'Time']);
      expect(tableBlock.rows).toHaveLength(2);
    }

    expect(
      site.shouldFollowLink?.('https://librivox.org/sense-and-sensibility-by-jane-austen/'),
    ).toBe(true);
    expect(
      site.shouldFollowLink?.(
        'https://librivox.org/pride-and-prejudice-by-jane-austen/download.mp3',
      ),
    ).toBe(false);
    expect(site.shouldFollowLink?.('https://librivox.org/pages/donate-to-librivox')).toBe(false);
    expect(site.shouldFollowLink?.('https://librivox.org/reader/5578')).toBe(false);
  });

  it('extracts Standard Ebooks fields (author, subjects) and filters download links', async () => {
    const html = await readFile(join(fixturesDir, 'ebook-page.html'), 'utf8');
    const site = getSiteConfig('standardebooks');

    const cleaned = cleanHtmlDocument({
      html,
      url: 'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice',
      site: site.id,
      extractSiteFields: site.extractSiteFields,
    });

    expect(cleaned.siteFields).toEqual({
      author: 'Jane Austen',
      subjects: ['Fiction', 'Romance', 'Social classes -- Fiction'],
    });

    expect(site.shouldFollowLink?.('https://standardebooks.org/ebooks?page=2')).toBe(true);
    expect(
      site.shouldFollowLink?.('https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice'),
    ).toBe(true);
    expect(
      site.shouldFollowLink?.(
        'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice/downloads/book.epub',
      ),
    ).toBe(false);
  });

  it('extracts deduplicated ul.tags subjects while ignoring external links in section#details', () => {
    const site = getSiteConfig('standardebooks');
    const html = `
      <!doctype html>
      <html>
        <head><title>Test Ebook</title></head>
        <body>
          <main>
            <article>
              <h1>Test Ebook</h1>
              <p class="author">Mary Shelley</p>
              <ul class="tags">
                <li><a href="/subjects/fiction">Fiction</a></li>
                <li><a href="/subjects/science-fiction">Science fiction</a></li>
                <li><a href="/subjects/fiction">Fiction</a></li>
              </ul>
              <section id="details">
                <ul>
                  <li><a href="https://github.com/standardebooks/test">This ebook’s source code at GitHub</a></li>
                  <li><a href="https://en.wikipedia.org/wiki/Test">This book at Wikipedia</a></li>
                </ul>
              </section>
            </article>
          </main>
        </body>
      </html>
    `;

    const cleaned = cleanHtmlDocument({
      html,
      url: 'https://standardebooks.org/ebooks/mary-shelley/frankenstein',
      site: site.id,
      extractSiteFields: site.extractSiteFields,
    });

    expect(cleaned.siteFields).toEqual({
      author: 'Mary Shelley',
      subjects: ['Fiction', 'Science fiction'],
    });
  });

  it('deduplicates LibriVox readers across multiple chapters and ignores empty reader cells', () => {
    const site = getSiteConfig('librivox');
    const html = `
      <!doctype html>
      <html>
        <head><title>The Count of Monte Cristo | LibriVox</title></head>
        <body>
          <main>
            <h1>The Count of Monte Cristo</h1>
            <p class="book-page-author"><a href="/author/431">Alexandre Dumas (1802 - 1870)</a></p>
            <table class="chapter-download">
              <thead>
                <tr><th>Section</th><th>Chapter</th><th>Reader</th><th>Time</th></tr>
              </thead>
              <tbody>
                <tr><td>00</td><td>Cast list</td><td>Kristin G.</td><td>00:04:09</td></tr>
                <tr><td>01</td><td>Chapter 1</td><td>Group</td><td>00:17:12</td></tr>
                <tr><td>02</td><td>Chapter 2</td><td>Kristin G.</td><td>00:14:43</td></tr>
                <tr><td>03</td><td>Chapter 3</td><td>   </td><td>00:10:00</td></tr>
              </tbody>
            </table>
          </main>
        </body>
      </html>
    `;

    const cleaned = cleanHtmlDocument({
      html,
      url: 'https://librivox.org/the-count-of-monte-cristo-by-alexandre-dumas-4',
      site: site.id,
      extractSiteFields: site.extractSiteFields,
    });

    expect(cleaned.siteFields).toEqual({
      author: 'Alexandre Dumas (1802 - 1870)',
      chapterCount: 4,
      readers: ['Kristin G.', 'Group'],
    });
  });

  it('skips Standard Ebooks /feeds and /downloads pages and extracts author fallback from meta or title', () => {
    const site = getSiteConfig('standardebooks');

    expect(site.shouldFollowLink?.('https://standardebooks.org/ebooks/herman-melville/feeds')).toBe(
      false,
    );
    expect(
      site.shouldFollowLink?.('https://standardebooks.org/ebooks/herman-melville/downloads'),
    ).toBe(false);
    expect(
      site.shouldFollowLink?.(
        'https://standardebooks.org/ebooks/herman-melville/downloads/book.epub',
      ),
    ).toBe(false);
    expect(
      site.shouldFollowLink?.('https://standardebooks.org/ebooks/herman-melville/short-fiction'),
    ).toBe(true);

    const htmlWithTitleAuthor = `
      <!doctype html>
      <html>
        <head>
          <title>Short Fiction, by Herman Melville - Free ebook download - Standard Ebooks: Free and liberated ebooks</title>
        </head>
        <body>
          <main>
            <article>
              <h1>Short Fiction</h1>
              <h2>Description</h2>
              <p>A collection of short stories and novellas.</p>
              <ul class="tags">
                <li><a href="/subjects/fiction">Fiction</a></li>
              </ul>
            </article>
          </main>
        </body>
      </html>
    `;

    const cleanedTitleFallback = cleanHtmlDocument({
      html: htmlWithTitleAuthor,
      url: 'https://standardebooks.org/ebooks/herman-melville/short-fiction',
      site: site.id,
      extractSiteFields: site.extractSiteFields,
    });

    expect(cleanedTitleFallback.siteFields).toEqual({
      author: 'Herman Melville',
      subjects: ['Fiction'],
    });

    const htmlWithMetaAuthor = `
      <!doctype html>
      <html>
        <head>
          <title>Frankenstein — Standard Ebooks</title>
          <meta name="author" content="Mary Shelley" />
        </head>
        <body>
          <main>
            <article>
              <h1>Frankenstein</h1>
              <p>The modern Prometheus.</p>
            </article>
          </main>
        </body>
      </html>
    `;

    const cleanedMetaFallback = cleanHtmlDocument({
      html: htmlWithMetaAuthor,
      url: 'https://standardebooks.org/ebooks/mary-shelley/frankenstein',
      site: site.id,
      extractSiteFields: site.extractSiteFields,
    });

    expect(cleanedMetaFallback.siteFields).toEqual({
      author: 'Mary Shelley',
    });
  });
});
