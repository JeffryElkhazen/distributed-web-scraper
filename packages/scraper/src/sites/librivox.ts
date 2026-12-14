import type { CheerioAPI } from 'cheerio';
import type { SiteConfig } from './types.js';

export const librivoxConfig: SiteConfig = Object.freeze({
  id: 'librivox',
  name: 'LibriVox Public Domain Audiobooks',
  seedUrl:
    'https://librivox.org/search?primary_key=0&search_category=title&search_page=1&search_form=get_results',
  allowedDomain: 'librivox.org',
  fetchMode: 'playwright',
  rateLimitRps: 1,
  defaultMaxDepth: 3,
  defaultMaxPages: 150,
  waitForSelector: '.catalog-result, .chapter-download, .main-content, main',
  shouldFollowLink: (url: string): boolean => {
    try {
      const { pathname } = new URL(url);
      if (/\.(mp3|zip|ogg|m4b|rss|xml|pdf|jpg|png|css|js)$/i.test(pathname)) {
        return false;
      }
      if (
        pathname.startsWith('/uploads/') ||
        pathname.startsWith('/auth/') ||
        pathname.startsWith('/rss/') ||
        pathname.startsWith('/pages/') ||
        pathname.startsWith('/reader/') ||
        pathname.startsWith('/forum/')
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  },
  extractSiteFields: ($: CheerioAPI): Record<string, unknown> => {
    const fields: Record<string, unknown> = {};

    const author = $('.book-page-author a, .book-author')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim();
    if (author) {
      fields['author'] = author;
    }

    $('dl.product-details dt').each((_, dt) => {
      const label = $(dt).text().trim().toLowerCase();
      const value = $(dt).next('dd').text().replace(/\s+/g, ' ').trim();
      if (label.includes('running time') && value) {
        fields['runtime'] = value;
      }
    });

    $('.book-page-genre').each((_, p) => {
      const text = $(p).text().replace(/\s+/g, ' ').trim();
      if (/^language:/i.test(text)) {
        fields['language'] = text.replace(/^language:\s*/i, '').trim();
      } else if (/^genre\(s\):/i.test(text)) {
        fields['genre'] = text.replace(/^genre\(s\):\s*/i, '').trim();
      }
    });

    const chapterRows = $('table.chapter-download tbody tr').length;
    if (chapterRows > 0) {
      fields['chapterCount'] = chapterRows;
    }

    const headerCells = $('table.chapter-download thead th')
      .map((_, th) => $(th).text().replace(/\s+/g, ' ').trim().toLowerCase())
      .get();
    const matchedReaderIdx = headerCells.findIndex(
      (header) => header.includes('reader') || header.includes('narrator'),
    );
    const readerColumnIndex = matchedReaderIdx >= 0 ? matchedReaderIdx : 2;

    const readerSet = new Set<string>();
    $('table.chapter-download tbody tr').each((_, tr) => {
      const cells = $(tr).find('td');
      if (cells.length > readerColumnIndex) {
        const reader = cells.eq(readerColumnIndex).text().replace(/\s+/g, ' ').trim();
        if (reader) {
          readerSet.add(reader);
        }
      }
    });
    if (readerSet.size > 0) {
      fields['readers'] = Array.from(readerSet);
    }

    return fields;
  },
});
