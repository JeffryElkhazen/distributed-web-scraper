import { createHash } from 'node:crypto';
import type { ContentBlock } from '@scraper/shared';

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, canonicalize(v)] as const);
    return Object.fromEntries(entries);
  }
  return value;
}

export function computeContentHash(input: {
  readonly title: string;
  readonly blocks: readonly ContentBlock[];
  readonly siteFields: Readonly<Record<string, unknown>>;
}): string {
  const canonicalPayload = JSON.stringify(
    canonicalize({
      title: input.title,
      blocks: input.blocks,
      siteFields: input.siteFields,
    }),
  );

  return createHash('sha256').update(canonicalPayload).digest('hex');
}

export type PageChangeStatus = 'not_modified_304' | 'created' | 'unchanged' | 'changed';

export function detectPageChange(input: {
  readonly httpStatus: number;
  readonly previousHash: string | undefined;
  readonly newHash: string | undefined;
}): PageChangeStatus {
  if (input.httpStatus === 304) {
    return 'not_modified_304';
  }
  if (!input.previousHash) {
    return 'created';
  }
  if (input.previousHash === input.newHash) {
    return 'unchanged';
  }
  return 'changed';
}

export function buildConditionalHeaders(input: {
  readonly etag?: string | undefined;
  readonly lastModified?: string | undefined;
}): Readonly<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (input.etag) {
    headers['If-None-Match'] = input.etag;
  }
  if (input.lastModified) {
    headers['If-Modified-Since'] = input.lastModified;
  }
  return Object.freeze(headers);
}
