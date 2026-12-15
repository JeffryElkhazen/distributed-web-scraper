import type {
  AskRequestPayload,
  AskResponse,
  ChunkProfile,
  GraphNodesSearchResponse,
  GraphSubgraph,
  HybridSearchResponse,
  IndexStatsResponse,
  KgNodeType,
  ReindexRequestPayload,
  ReindexResponse,
} from './phase2-types.js';

export type * from './phase2-types.js';

export type UserRole = 'admin' | 'viewer';

export interface AuthUser {
  readonly id: string;
  readonly email: string;
  readonly role: UserRole;
}

export interface HealthResponse {
  readonly status: string;
  readonly database: string;
  readonly redis: string;
  readonly queueLength: number;
  readonly activeWorkers: number;
  readonly queue: {
    readonly waiting: number;
    readonly active: number;
    readonly delayed: number;
    readonly failed: number;
    readonly completed: number;
  };
}

export interface CrawlItem {
  readonly id: string;
  readonly site: string;
  readonly mode: 'full' | 'incremental';
  readonly status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  readonly seed_url: string;
  readonly max_depth: number;
  readonly max_pages: number;
  readonly pages_fetched: number;
  readonly pages_unchanged: number;
  readonly pages_updated: number;
  readonly pages_failed: number;
  readonly started_at: string;
  readonly finished_at: string | null;
}

export interface DlqItem {
  readonly id: string;
  readonly crawl_id: string | null;
  readonly site: string;
  readonly url: string;
  readonly depth: number;
  readonly attempts: number;
  readonly last_error: string;
  readonly status: 'failed' | 'retried' | 'resolved';
  readonly failed_at: string;
  readonly retried_at: string | null;
  readonly resolved_at?: string | null;
}

export type ContentBlock =
  | { readonly type: 'heading'; readonly level: number; readonly text: string }
  | { readonly type: 'paragraph'; readonly text: string }
  | { readonly type: 'list'; readonly ordered: boolean; readonly items: readonly string[] }
  | {
      readonly type: 'table';
      readonly headers: readonly string[];
      readonly rows: readonly (readonly string[])[];
    };

export interface DocumentItem {
  readonly id: string;
  readonly site: string;
  readonly url: string;
  readonly status: 'active' | 'removed';
  readonly current_version: number;
  readonly title: string;
  readonly content_blocks: readonly ContentBlock[];
  readonly site_fields: Readonly<Record<string, unknown>>;
  readonly content_hash: string;
  readonly latest_raw_page_id: string | null;
  readonly first_crawled_at: string;
  readonly last_crawled_at: string;
  readonly links?: readonly { readonly target_url: string; readonly link_text: string }[];
}

export interface DocumentVersionItem {
  readonly id: string;
  readonly version_number: number;
  readonly title: string;
  readonly content_blocks: readonly ContentBlock[];
  readonly site_fields: Readonly<Record<string, unknown>>;
  readonly content_hash: string;
  readonly crawled_at: string;
}

export interface SearchHit {
  readonly id: string;
  readonly site: string;
  readonly url: string;
  readonly title: string;
  readonly current_version: number;
  readonly rank: number;
  readonly snippet: string;
  readonly last_crawled_at: string;
}

export interface RawPageItem {
  readonly id: string;
  readonly status_code: number;
  readonly raw_html: string;
  readonly etag: string | null;
  readonly last_modified: string | null;
  readonly fetched_at: string;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly token: string | null;
  private readonly fetchImpl: typeof fetch;

  constructor(
    baseUrl = '/api',
    token: string | null = null,
    fetchImpl: typeof fetch = (input, init) => globalThis.fetch(input, init),
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.token = token;
    this.fetchImpl = fetchImpl === globalThis.fetch ? fetchImpl.bind(globalThis) : fetchImpl;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
    };

    const fetchFn = this.fetchImpl;
    const response = await fetchFn(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      try {
        const body = (await response.json()) as {
          error?: string;
          message?: string;
          details?: readonly string[];
        };
        if (body.error && body.message) {
          message = `${body.error}: ${body.message}`;
        } else if (body.error && Array.isArray(body.details) && body.details.length > 0) {
          message = `${body.error} (${body.details.join('; ')})`;
        } else if (body.error) {
          message = body.error;
        }
      } catch {
        // Use HTTP status fallback when response body is not JSON.
      }
      throw new Error(message);
    }

    return (await response.json()) as T;
  }

  login(email: string, password: string): Promise<{ token: string; user: AuthUser }> {
    return this.request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  }

  getHealth(): Promise<HealthResponse> {
    return this.request('/health');
  }

  listCrawls(): Promise<{ items: readonly CrawlItem[] }> {
    return this.request('/crawls');
  }

  startCrawl(payload: {
    readonly site: string;
    readonly mode: 'full' | 'incremental';
    readonly maxPages?: number;
    readonly maxDepth?: number;
  }): Promise<CrawlItem> {
    return this.request('/crawls', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  cancelCrawl(id: string): Promise<{ crawl: CrawlItem; removedQueuedJobs: number }> {
    return this.request(`/crawls/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  }

  getDlq(): Promise<{ items: readonly DlqItem[] }> {
    return this.request('/dlq');
  }

  retryDlqJob(id: string): Promise<{ ok: boolean }> {
    return this.request(`/dlq/${encodeURIComponent(id)}/retry`, { method: 'POST' });
  }

  listDocuments(
    site?: string,
    page = 1,
    pageSize = 30,
  ): Promise<{ total: number; page: number; pageSize: number; items: readonly DocumentItem[] }> {
    const params = new URLSearchParams();
    if (site) {
      params.set('site', site);
    }
    params.set('page', String(page));
    params.set('pageSize', String(pageSize));
    return this.request(`/documents?${params.toString()}`);
  }

  getDocument(id: string): Promise<DocumentItem> {
    return this.request(`/documents/${encodeURIComponent(id)}`);
  }

  getDocumentVersions(id: string): Promise<{ versions: readonly DocumentVersionItem[] }> {
    return this.request(`/documents/${encodeURIComponent(id)}/versions`);
  }

  getRawPage(rawPageId: string): Promise<RawPageItem> {
    return this.request(`/pages/${encodeURIComponent(rawPageId)}/raw`);
  }

  search(
    query: string,
    site?: string,
    page = 1,
    pageSize = 30,
  ): Promise<{ results: readonly SearchHit[] }> {
    const params = new URLSearchParams({ q: query });
    if (site) {
      params.set('site', site);
    }
    params.set('page', String(page));
    params.set('pageSize', String(pageSize));
    return this.request(`/search?${params.toString()}`);
  }

  hybridSearch(input: {
    readonly query: string;
    readonly site?: string | undefined;
    readonly chunkProfile?: ChunkProfile | undefined;
    readonly topK?: number | undefined;
    readonly rerank?: boolean | undefined;
  }): Promise<HybridSearchResponse> {
    const params = new URLSearchParams({ q: input.query });
    if (input.site) {
      params.set('site', input.site);
    }
    if (input.chunkProfile) {
      params.set('chunkProfile', input.chunkProfile);
    }
    if (input.topK !== undefined) {
      params.set('topK', String(input.topK));
    }
    if (input.rerank !== undefined) {
      params.set('rerank', String(input.rerank));
    }
    return this.request(`/search/hybrid?${params.toString()}`);
  }

  ask(payload: AskRequestPayload): Promise<AskResponse> {
    return this.request('/ask', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  searchGraphNodes(
    query: string,
    type?: KgNodeType,
    limit?: number,
  ): Promise<GraphNodesSearchResponse> {
    const params = new URLSearchParams({ q: query });
    if (type) {
      params.set('type', type);
    }
    if (limit !== undefined) {
      params.set('limit', String(limit));
    }
    return this.request(`/graph/nodes?${params.toString()}`);
  }

  getGraphNeighbors(
    nodeId: string,
    options: {
      readonly depth?: number | undefined;
      readonly includeLinkEdges?: boolean | undefined;
      readonly maxEdges?: number | undefined;
    } = {},
  ): Promise<GraphSubgraph> {
    const params = new URLSearchParams();
    if (options.depth !== undefined) {
      params.set('depth', String(options.depth));
    }
    if (options.includeLinkEdges !== undefined) {
      params.set('includeLinkEdges', String(options.includeLinkEdges));
    }
    if (options.maxEdges !== undefined) {
      params.set('maxEdges', String(options.maxEdges));
    }
    const qs = params.toString();
    return this.request(
      `/graph/nodes/${encodeURIComponent(nodeId)}/neighbors${qs ? `?${qs}` : ''}`,
    );
  }

  getIndexStats(): Promise<IndexStatsResponse> {
    return this.request('/index/stats');
  }

  triggerReindex(payload: ReindexRequestPayload = {}): Promise<ReindexResponse> {
    return this.request('/index/reindex', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
}
