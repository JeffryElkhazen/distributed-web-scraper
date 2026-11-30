import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validateCleanedDocument } from '@scraper/shared';
import { cleanHtmlDocument } from '../src/html-cleaner.js';
import { computeContentHash } from '../src/change-detector.js';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

describe('cleanHtmlDocument (saved HTML fixtures)', () => {
  it('strips scripts, styles, nav, footer, and ads while keeping headings, paragraphs, lists, tables, and normalized links', async () => {
    const html = await readFile(join(fixturesDir, 'book-page.html'), 'utf8');
    const url = 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html';

    const cleaned = cleanHtmlDocument({
      html,
      url,
      site: 'books-toscrape',
      extractSiteFields: ($) => ({
        priceText: $('.price_color').first().text().trim(),
        availability: $('.instock.availability').first().text().trim(),
      }),
    });

    expect(cleaned.title).toBe('A Light in the Attic');

    // Noise elements must be stripped
    const allText = JSON.stringify(cleaned.blocks);
    expect(allText).not.toContain('should-be-stripped');
    expect(allText).not.toContain('Buy now limited offer ad noise');
    expect(allText).not.toContain('Copyright Books to Scrape Sandbox');

    // Structured blocks preserved
    const headings = cleaned.blocks.filter((b) => b.type === 'heading');
    const lists = cleaned.blocks.filter((b) => b.type === 'list');
    const tables = cleaned.blocks.filter((b) => b.type === 'table');

    expect(headings.some((h) => h.level === 1 && h.text === 'A Light in the Attic')).toBe(true);
    expect(headings.some((h) => h.level === 2 && h.text === 'Product Information')).toBe(true);
    expect(lists).toHaveLength(1);
    expect(lists[0]?.type === 'list' && lists[0].items).toEqual([
      'Classic Poetry',
      'Illustrated Edition',
    ]);

    // Table extracted as structured headers + rows
    expect(tables).toHaveLength(1);
    if (tables[0]?.type === 'table') {
      expect(tables[0].headers).toEqual(['Attribute', 'Value']);
      expect(tables[0].rows).toContainEqual(['UPC', 'a897fe39b1053632']);
      expect(tables[0].rows).toContainEqual(['Price (excl. tax)', '£51.77']);
    }

    // Site-specific fields extracted
    expect(cleaned.siteFields).toEqual({
      priceText: '£51.77',
      availability: 'In stock (22 available)',
    });

    // Links resolved, normalized (utm_source + fragment removed), and mailto ignored
    expect(cleaned.links).toContainEqual({
      targetUrl: 'https://books.toscrape.com/catalogue/category/books/poetry_23/index.html',
      linkText: 'Poetry Category',
    });
    expect(cleaned.links.some((l) => l.targetUrl.startsWith('mailto:'))).toBe(false);

    // Passes Zod document validation cleanly
    const validation = validateCleanedDocument({
      ...cleaned,
      crawledAt: '2026-11-29T12:00:00.000Z',
    });
    expect(validation.ok).toBe(true);
  });

  it('produces a different contentHash when a saved HTML page is edited between crawls', async () => {
    const v1Html = await readFile(join(fixturesDir, 'book-page.html'), 'utf8');
    const v2Html = await readFile(join(fixturesDir, 'edited-book-page.html'), 'utf8');
    const url = 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html';

    const docV1 = cleanHtmlDocument({ html: v1Html, url, site: 'books-toscrape' });
    const docV2 = cleanHtmlDocument({ html: v2Html, url, site: 'books-toscrape' });

    expect(docV1.contentHash).toBe(
      computeContentHash({
        title: docV1.title,
        blocks: docV1.blocks,
        siteFields: docV1.siteFields,
      }),
    );
    expect(docV1.contentHash).not.toBe(docV2.contentHash);
  });

  it('cleans Standard Ebooks HTML fixture with ordered list and relative author link', async () => {
    const html = await readFile(join(fixturesDir, 'ebook-page.html'), 'utf8');
    const url = 'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice';

    const cleaned = cleanHtmlDocument({ html, url, site: 'standardebooks' });
    expect(cleaned.title).toBe('Pride and Prejudice');

    const orderedList = cleaned.blocks.find((b) => b.type === 'list');
    expect(orderedList).toEqual({
      type: 'list',
      ordered: true,
      items: ['Fiction', 'Romance', 'Social classes -- Fiction'],
    });

    expect(cleaned.links).toContainEqual({
      targetUrl: 'https://standardebooks.org/ebooks/jane-austen',
      linkText: 'More by Jane Austen',
    });
  });

  it('uses body instead of only the first article on multi-article catalog listing pages', () => {
    const html = `<!doctype html>
      <html>
        <head><title>All products</title></head>
        <body>
          <section>
            <article class="product_pod"><h3><a href="book-1/index.html">Book One</a></h3></article>
            <article class="product_pod"><h3><a href="book-2/index.html">Book Two</a></h3></article>
            <ul class="pager"><li class="next"><a href="page-2.html">next</a></li></ul>
          </section>
        </body>
      </html>`;

    const cleaned = cleanHtmlDocument({
      html,
      url: 'https://books.toscrape.com/catalogue/page-1.html',
      site: 'books-toscrape',
    });

    const targets = cleaned.links.map((l) => l.targetUrl);
    expect(targets).toContain('https://books.toscrape.com/catalogue/book-1/index.html');
    expect(targets).toContain('https://books.toscrape.com/catalogue/book-2/index.html');
    expect(targets).toContain('https://books.toscrape.com/catalogue/page-2.html');
  });
});
