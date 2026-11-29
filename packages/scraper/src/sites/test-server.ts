import type { CheerioAPI } from 'cheerio';
import type { SiteConfig } from './types.js';

export const testServerConfig: SiteConfig = Object.freeze({
  id: 'test-server',
  name: 'Local Fault & Benchmark Test Server',
  seedUrl: 'http://test-server:4000/catalog?page=1',
  allowedDomain: 'test-server',
  fetchMode: 'http',
  rateLimitRps: 50,
  defaultMaxDepth: 35,
  defaultMaxPages: 600,
  shouldFollowLink: (url: string): boolean => {
    try {
      const { pathname } = new URL(url);
      return (
        pathname.startsWith('/catalog') ||
        pathname.startsWith('/books/') ||
        pathname.startsWith('/mutable') ||
        pathname.startsWith('/fail/')
      );
    } catch {
      return false;
    }
  },
  extractSiteFields: ($: CheerioAPI): Record<string, unknown> => {
    const fields: Record<string, unknown> = {};
    $('table tbody tr').each((_, tr) => {
      const key = $(tr).find('th').first().text().trim().toLowerCase();
      const value = $(tr).find('td').first().text().trim();
      if (key && value) {
        fields[key] = value;
      }
    });
    return fields;
  },
});
