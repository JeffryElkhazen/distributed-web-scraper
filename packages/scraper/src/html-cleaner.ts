import { load, type CheerioAPI } from 'cheerio';
import type { ContentBlock, ExtractedLink } from '@scraper/shared';
import { computeContentHash } from './change-detector.js';
import { normalizeUrl } from './url-normalizer.js';

const NOISE_SELECTORS = [
  'script',
  'style',
  'noscript',
  'svg',
  'iframe',
  'template',
  'nav',
  'footer',
  'header',
  'aside',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '.ad',
  '.ads',
  '.advertisement',
  '.cookie-banner',
].join(', ');

function cleanText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export interface CleanHtmlInput {
  readonly html: string;
  readonly url: string;
  readonly site: string;
  readonly extractSiteFields?: ($: CheerioAPI) => Record<string, unknown>;
}

export interface CleanedPageDraft {
  readonly url: string;
  readonly site: string;
  readonly title: string;
  readonly blocks: readonly ContentBlock[];
  readonly siteFields: Readonly<Record<string, unknown>>;
  readonly contentHash: string;
  readonly links: readonly ExtractedLink[];
}

function extractTableBlock($: CheerioAPI, tableEl: Parameters<CheerioAPI>[0]): ContentBlock | null {
  const $table = $(tableEl);
  const headers: string[] = [];

  $table
    .find('thead tr')
    .first()
    .find('th, td')
    .each((_, cell) => {
      headers.push(cleanText($(cell).text()));
    });

  const rows: string[][] = [];
  const rowSelector = headers.length > 0 ? 'tbody tr' : 'tr';

  $table.find(rowSelector).each((rowIndex, tr) => {
    const cells: string[] = [];
    $(tr)
      .find('th, td')
      .each((_, cell) => {
        cells.push(cleanText($(cell).text()));
      });

    if (cells.length === 0 || cells.every((c) => c === '')) {
      return;
    }

    if (headers.length === 0 && rowIndex === 0 && $(tr).find('th').length === cells.length) {
      headers.push(...cells);
      return;
    }

    rows.push(cells);
  });

  if (rows.length === 0) {
    return null;
  }

  return Object.freeze({
    type: 'table' as const,
    headers: Object.freeze(headers) as string[],
    rows: Object.freeze(rows) as string[][],
  });
}

export function cleanHtmlDocument(input: CleanHtmlInput): CleanedPageDraft {
  const $raw = load(input.html);
  const siteFields = input.extractSiteFields ? { ...input.extractSiteFields($raw) } : {};

  // Work on a fresh DOM copy so site-specific extractor sees original page if needed
  const $ = load(input.html);
  const headTitle = cleanText($('title').first().text());

  $(NOISE_SELECTORS).remove();

  const $root = $('main').first().length
    ? $('main').first()
    : $('article').first().length
      ? $('article').first()
      : $('body');

  const h1Title = cleanText($root.find('h1').first().text());
  const title = h1Title || headTitle || input.url;

  const blocks: ContentBlock[] = [];

  $root.find('h1, h2, h3, h4, h5, h6, p, ul, ol, table').each((_, el) => {
    const $el = $(el);
    // Avoid duplicating elements nested inside tables or lists already captured as structured blocks
    if (
      $el.parents('table').length > 0 ||
      ($el.is('p, ul, ol') && $el.parents('ul, ol').length > 0)
    ) {
      return;
    }

    const tag = el.tagName.toLowerCase();

    if (/^h[1-6]$/.test(tag)) {
      const text = cleanText($el.text());
      if (text) {
        blocks.push({
          type: 'heading',
          level: Number(tag[1]),
          text,
        });
      }
      return;
    }

    if (tag === 'p') {
      const text = cleanText($el.text());
      if (text) {
        blocks.push({ type: 'paragraph', text });
      }
      return;
    }

    if (tag === 'ul' || tag === 'ol') {
      const items: string[] = [];
      $el.children('li').each((_, li) => {
        const text = cleanText($(li).text());
        if (text) {
          items.push(text);
        }
      });
      if (items.length > 0) {
        blocks.push({
          type: 'list',
          ordered: tag === 'ol',
          items,
        });
      }
      return;
    }

    if (tag === 'table') {
      const tableBlock = extractTableBlock($, el);
      if (tableBlock) {
        blocks.push(tableBlock);
      }
    }
  });

  // Extract and normalize links from cleaned main content
  const linkMap = new Map<string, string>();
  $root.find('a[href]').each((_, anchor) => {
    const href = $(anchor).attr('href');
    if (!href) {
      return;
    }
    const normalized = normalizeUrl(href, input.url);
    if (!normalized) {
      return;
    }
    const linkText = cleanText($(anchor).text()).slice(0, 500);
    if (!linkMap.has(normalized)) {
      linkMap.set(normalized, linkText);
    }
  });

  const links: ExtractedLink[] = Array.from(linkMap.entries()).map(([targetUrl, linkText]) => ({
    targetUrl,
    linkText,
  }));

  const contentHash = computeContentHash({ title, blocks, siteFields });

  return Object.freeze({
    url: input.url,
    site: input.site,
    title,
    blocks: Object.freeze(blocks),
    siteFields: Object.freeze(siteFields),
    contentHash,
    links: Object.freeze(links),
  });
}
