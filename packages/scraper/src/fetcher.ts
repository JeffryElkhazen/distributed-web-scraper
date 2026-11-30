import { chromium, type Browser } from 'playwright-core';
import { buildConditionalHeaders } from './change-detector.js';

export type FetchMode = 'http' | 'playwright';

export interface FetchPageRequest {
  readonly url: string;
  readonly etag?: string | undefined;
  readonly lastModified?: string | undefined;
  readonly waitForSelector?: string | undefined;
}

export interface FetchPageResult {
  readonly statusCode: number;
  readonly html: string;
  readonly etag?: string | undefined;
  readonly lastModified?: string | undefined;
  readonly retryAfter?: string | undefined;
  readonly notModified: boolean;
}

export interface PageFetcher {
  fetchPage(request: FetchPageRequest): Promise<FetchPageResult>;
  close(): Promise<void>;
}

export class HttpFetcher implements PageFetcher {
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    readonly userAgent: string;
    readonly timeoutMs: number;
    readonly fetchImpl?: typeof fetch;
  }) {
    this.userAgent = options.userAgent;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async fetchPage(request: FetchPageRequest): Promise<FetchPageResult> {
    const conditionalHeaders = buildConditionalHeaders({
      etag: request.etag,
      lastModified: request.lastModified,
    });

    const response = await this.fetchImpl(request.url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: {
        'User-Agent': this.userAgent,
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        ...conditionalHeaders,
      },
    });

    const etag = response.headers.get('etag') ?? undefined;
    const lastModified = response.headers.get('last-modified') ?? undefined;
    const retryAfter = response.headers.get('retry-after') ?? undefined;

    if (response.status === 304) {
      return Object.freeze({
        statusCode: 304,
        html: '',
        etag,
        lastModified,
        retryAfter,
        notModified: true,
      });
    }

    const html = await response.text();
    return Object.freeze({
      statusCode: response.status,
      html,
      etag,
      lastModified,
      retryAfter,
      notModified: false,
    });
  }

  async close(): Promise<void> {
    // Plain HTTP fetch requires no browser teardown.
  }
}

export class PlaywrightFetcher implements PageFetcher {
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private browser: Browser | null = null;

  constructor(options: { readonly userAgent: string; readonly timeoutMs: number }) {
    this.userAgent = options.userAgent;
    this.timeoutMs = options.timeoutMs;
  }

  private async getBrowser(): Promise<Browser> {
    if (!this.browser) {
      this.browser = await chromium.launch({ headless: true });
    }
    return this.browser;
  }

  async fetchPage(request: FetchPageRequest): Promise<FetchPageResult> {
    const browser = await this.getBrowser();
    const context = await browser.newContext({ userAgent: this.userAgent });
    const page = await context.newPage();

    try {
      const response = await page.goto(request.url, {
        waitUntil: 'domcontentloaded',
        timeout: this.timeoutMs,
      });

      if (request.waitForSelector) {
        await page
          .waitForSelector(request.waitForSelector, { timeout: this.timeoutMs })
          .catch(() => {
            // Proceed with currently rendered DOM if a non-matching subpage lacks the hint selector.
          });
      } else {
        await page.waitForLoadState('networkidle', { timeout: this.timeoutMs }).catch(() => {
          // Proceed with currently rendered DOM if long-polling keeps network busy.
        });
      }

      const html = await page.content();
      const statusCode = response?.status() ?? 200;
      const headers = response?.headers() ?? {};

      return Object.freeze({
        statusCode,
        html,
        etag: headers['etag'],
        lastModified: headers['last-modified'],
        retryAfter: headers['retry-after'],
        notModified: statusCode === 304,
      });
    } finally {
      await context.close();
    }
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
  }
}
