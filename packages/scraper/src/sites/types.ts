import type { CheerioAPI } from 'cheerio';
import type { SiteId } from '@scraper/shared';
import type { FetchMode } from '../fetcher.js';

export interface SiteConfig {
  readonly id: SiteId;
  readonly name: string;
  readonly seedUrl: string;
  readonly allowedDomain: string;
  readonly fetchMode: FetchMode;
  readonly rateLimitRps: number;
  readonly defaultMaxDepth: number;
  readonly defaultMaxPages: number;
  readonly waitForSelector?: string | undefined;
  readonly shouldFollowLink?: (url: string) => boolean;
  readonly extractSiteFields: ($: CheerioAPI) => Record<string, unknown>;
}
