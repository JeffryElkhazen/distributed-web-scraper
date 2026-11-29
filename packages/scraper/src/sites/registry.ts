import type { SiteId } from '@scraper/shared';
import { booksToScrapeConfig } from './books-toscrape.js';
import { librivoxConfig } from './librivox.js';
import { standardEbooksConfig } from './standardebooks.js';
import { testServerConfig } from './test-server.js';
import type { SiteConfig } from './types.js';

export const SITE_CONFIGS: Readonly<Record<SiteId, SiteConfig>> = Object.freeze({
  'books-toscrape': booksToScrapeConfig,
  librivox: librivoxConfig,
  standardebooks: standardEbooksConfig,
  'test-server': testServerConfig,
});

export function getSiteConfig(siteId: SiteId): SiteConfig {
  return SITE_CONFIGS[siteId];
}

export function listSiteConfigs(): readonly SiteConfig[] {
  return Object.freeze([
    booksToScrapeConfig,
    librivoxConfig,
    standardEbooksConfig,
    testServerConfig,
  ]);
}
