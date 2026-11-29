import robotsParser from 'robots-parser';

export interface RobotsCacheEntry {
  readonly status: number;
  readonly body: string;
}

export interface RobotsCache {
  get(origin: string): Promise<RobotsCacheEntry | null>;
  set(origin: string, entry: RobotsCacheEntry, ttlSeconds: number): Promise<void>;
}

export interface RobotsCheckResult {
  readonly allowed: boolean;
  readonly crawlDelaySeconds?: number | undefined;
}

export type RobotsFetcher = (robotsUrl: string, userAgent: string) => Promise<RobotsCacheEntry>;

export function createInMemoryRobotsCache(): RobotsCache {
  const store = new Map<string, { readonly entry: RobotsCacheEntry; readonly expiresAt: number }>();

  return {
    async get(origin: string): Promise<RobotsCacheEntry | null> {
      const hit = store.get(origin);
      if (!hit) {
        return null;
      }
      if (Date.now() > hit.expiresAt) {
        store.delete(origin);
        return null;
      }
      return hit.entry;
    },
    async set(origin: string, entry: RobotsCacheEntry, ttlSeconds: number): Promise<void> {
      store.set(origin, {
        entry: Object.freeze({ ...entry }),
        expiresAt: Date.now() + ttlSeconds * 1000,
      });
    },
  };
}

export async function defaultFetchRobotsTxt(
  robotsUrl: string,
  userAgent: string,
): Promise<RobotsCacheEntry> {
  const response = await fetch(robotsUrl, {
    headers: { 'User-Agent': userAgent },
    signal: AbortSignal.timeout(10_000),
  });
  const body = response.ok ? await response.text() : '';
  return Object.freeze({ status: response.status, body });
}

export class RobotsService {
  private readonly cache: RobotsCache;
  private readonly fetchRobotsTxt: RobotsFetcher;
  private readonly userAgent: string;
  private readonly ttlSeconds: number;

  constructor(options: {
    readonly cache: RobotsCache;
    readonly userAgent: string;
    readonly fetchRobotsTxt?: RobotsFetcher;
    readonly ttlSeconds?: number;
  }) {
    this.cache = options.cache;
    this.userAgent = options.userAgent;
    this.fetchRobotsTxt = options.fetchRobotsTxt ?? defaultFetchRobotsTxt;
    this.ttlSeconds = options.ttlSeconds ?? 3600;
  }

  async checkUrl(targetUrl: string): Promise<RobotsCheckResult> {
    const parsed = new URL(targetUrl);
    const origin = parsed.origin;
    const robotsUrl = `${origin}/robots.txt`;

    let cached = await this.cache.get(origin);
    if (!cached) {
      cached = await this.fetchRobotsTxt(robotsUrl, this.userAgent);
      await this.cache.set(origin, cached, this.ttlSeconds);
    }

    if (cached.status === 401 || cached.status === 403) {
      return Object.freeze({ allowed: false });
    }

    if (cached.status >= 400 && cached.status < 500) {
      return Object.freeze({ allowed: true });
    }

    if (cached.status >= 500) {
      return Object.freeze({ allowed: false });
    }

    const robots = robotsParser(robotsUrl, cached.body);
    const allowed = robots.isAllowed(targetUrl, this.userAgent) ?? true;
    const crawlDelaySeconds = robots.getCrawlDelay(this.userAgent);

    return Object.freeze(
      crawlDelaySeconds !== undefined ? { allowed, crawlDelaySeconds } : { allowed },
    );
  }
}
