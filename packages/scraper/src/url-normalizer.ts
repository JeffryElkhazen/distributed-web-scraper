const TRACKING_PARAM_PREFIXES = ['utm_'] as const;
const TRACKING_PARAM_NAMES = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
]);

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  if (TRACKING_PARAM_NAMES.has(lower)) {
    return true;
  }
  return TRACKING_PARAM_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function normalizeUrl(rawUrl: string, baseUrl?: string): string | null {
  let parsed: URL;
  try {
    parsed = baseUrl ? new URL(rawUrl.trim(), baseUrl) : new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();

  const isDefaultPort =
    (protocol === 'http:' && parsed.port === '80') ||
    (protocol === 'https:' && parsed.port === '443');
  const port = parsed.port && !isDefaultPort ? `:${parsed.port}` : '';

  let pathname = parsed.pathname || '/';
  if (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }

  const filteredParams = Array.from(parsed.searchParams.entries())
    .filter(([key]) => !isTrackingParam(key))
    .sort(([aKey, aVal], [bKey, bVal]) =>
      aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey),
    );

  const searchParams = new URLSearchParams();
  for (const [key, value] of filteredParams) {
    searchParams.append(key, value);
  }
  const queryString = searchParams.toString();

  return `${protocol}//${hostname}${port}${pathname}${queryString ? `?${queryString}` : ''}`;
}

export function isWithinCrawlScope(input: {
  readonly url: string;
  readonly allowedDomain: string;
  readonly depth: number;
  readonly maxDepth: number;
}): boolean {
  if (input.depth < 0 || input.depth > input.maxDepth) {
    return false;
  }
  try {
    const parsed = new URL(input.url);
    return parsed.hostname.toLowerCase() === input.allowedDomain.toLowerCase();
  } catch {
    return false;
  }
}
