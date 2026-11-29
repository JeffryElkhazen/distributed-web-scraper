import type { CheerioAPI } from 'cheerio';
import type { SiteConfig } from './types.js';

const STAR_RATING_MAP: Readonly<Record<string, number>> = {
  One: 1,
  Two: 2,
  Three: 3,
  Four: 4,
  Five: 5,
};

function parseRating($: CheerioAPI): number | undefined {
  const classes = ($('.star-rating').first().attr('class') ?? '').split(/\s+/);
  for (const cls of classes) {
    const rating = STAR_RATING_MAP[cls];
    if (rating !== undefined) {
      return rating;
    }
  }
  return undefined;
}

export const booksToScrapeConfig: SiteConfig = Object.freeze({
  id: 'books-toscrape',
  name: 'Books to Scrape',
  seedUrl: 'https://books.toscrape.com/catalogue/page-1.html',
  allowedDomain: 'books.toscrape.com',
  fetchMode: 'http',
  rateLimitRps: 2,
  defaultMaxDepth: 5,
  defaultMaxPages: 150,
  shouldFollowLink: (url: string): boolean => {
    try {
      const { pathname } = new URL(url);
      if (/\.(jpg|jpeg|png|gif|css|js|ico|svg)$/i.test(pathname)) {
        return false;
      }
      return pathname === '/' || pathname.startsWith('/catalogue/');
    } catch {
      return false;
    }
  },
  extractSiteFields: ($: CheerioAPI): Record<string, unknown> => {
    const fields: Record<string, unknown> = {};

    const priceRaw = $('.price_color').first().text().trim();
    const priceMatch = /([0-9]+(?:\.[0-9]+)?)/.exec(priceRaw);
    if (priceMatch?.[1]) {
      fields['price'] = Number(priceMatch[1]);
      fields['currency'] = priceRaw.includes('£') ? 'GBP' : 'USD';
    }

    const rating = parseRating($);
    if (rating !== undefined) {
      fields['rating'] = rating;
    }

    const availText = $('.instock.availability').first().text().replace(/\s+/g, ' ').trim();
    if (availText) {
      fields['inStock'] = /in stock/i.test(availText);
      const countMatch = /\((\d+)\s+available\)/i.exec(availText);
      if (countMatch?.[1]) {
        fields['stockCount'] = Number(countMatch[1]);
      }
    }

    $('table tr').each((_, tr) => {
      const label = $(tr).find('th').first().text().trim().toLowerCase();
      const value = $(tr).find('td').first().text().trim();
      if (label === 'upc' && value) {
        fields['upc'] = value;
      }
    });

    const breadcrumbLinks = $('nav[aria-label="breadcrumb"] a, ul.breadcrumb li a')
      .map((_, a) => $(a).text().trim())
      .get()
      .filter((t) => t && t.toLowerCase() !== 'home' && t.toLowerCase() !== 'books');
    if (breadcrumbLinks.length > 0) {
      fields['category'] = breadcrumbLinks[breadcrumbLinks.length - 1];
    }

    return fields;
  },
});
