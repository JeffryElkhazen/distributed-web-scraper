import type { CheerioAPI } from 'cheerio';
import type { SiteConfig } from './types.js';

export const standardEbooksConfig: SiteConfig = Object.freeze({
  id: 'standardebooks',
  name: 'Standard Ebooks',
  seedUrl: 'https://standardebooks.org/ebooks?page=1',
  allowedDomain: 'standardebooks.org',
  fetchMode: 'http',
  rateLimitRps: 1,
  defaultMaxDepth: 15,
  defaultMaxPages: 200,
  shouldFollowLink: (url: string): boolean => {
    try {
      const { pathname } = new URL(url);
      if (
        /(^|\/)(downloads|feeds)(\/|$)/i.test(pathname) ||
        pathname.includes('/text') ||
        pathname.startsWith('/honeypot') ||
        /\.(epub|azw3|kepub|xhtml|xml|jpg|png|svg|css|js)$/i.test(pathname)
      ) {
        return false;
      }
      return pathname === '/ebooks' || pathname.startsWith('/ebooks/');
    } catch {
      return false;
    }
  },
  extractSiteFields: ($: CheerioAPI): Record<string, unknown> => {
    const fields: Record<string, unknown> = {};

    const primaryAuthor = $(
      'p[typeof="schema:Person"] a, a[rel="schema:author"], p.author, .author',
    )
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim();

    const metaOrSchemaAuthor =
      primaryAuthor ||
      ($('meta[name="author"]').attr('content') ?? '').replace(/\s+/g, ' ').trim() ||
      $('[property="schema:author"] [property="schema:name"], [property="schema:author"]')
        .first()
        .text()
        .replace(/\s+/g, ' ')
        .trim();

    let author = metaOrSchemaAuthor;
    if (!author) {
      const titleText = $('title').first().text().replace(/\s+/g, ' ').trim();
      const titleMatch = /,\s*by\s+([^–—-]+?)\s*(?:[-–—]|$)/i.exec(titleText);
      if (titleMatch?.[1]) {
        author = titleMatch[1].trim();
      }
    }

    if (author) {
      fields['author'] = author;
    }

    const subjectSet = new Set<string>();
    $('ul.tags li a').each((_, el) => {
      const text = $(el).text().replace(/\s+/g, ' ').trim();
      if (text) {
        subjectSet.add(text);
      }
    });

    if (subjectSet.size === 0) {
      $('h2').each((_, h2) => {
        if ($(h2).text().trim().toLowerCase() === 'subjects') {
          $(h2)
            .next('ol, ul')
            .find('li')
            .each((__, li) => {
              const text = $(li).text().replace(/\s+/g, ' ').trim();
              if (text) {
                subjectSet.add(text);
              }
            });
        }
      });
    }

    if (subjectSet.size > 0) {
      fields['subjects'] = Array.from(subjectSet);
    }

    const readingDetails = $('#reading-ease, .reading-ease').first().text().replace(/\s+/g, ' ');
    const wordMatch = /([\d,]+)\s+words/i.exec(readingDetails);
    if (wordMatch?.[1]) {
      fields['wordCount'] = Number(wordMatch[1].replaceAll(',', ''));
    }
    const timeMatch = /take\s+about\s+([^.]+?)\s+to\s+read/i.exec(readingDetails);
    if (timeMatch?.[1]) {
      fields['readingTime'] = timeMatch[1].trim();
    }

    return fields;
  },
});
