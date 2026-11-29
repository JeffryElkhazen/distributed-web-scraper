const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

export function isRetryableStatus(statusCode: number): boolean {
  return RETRYABLE_HTTP_STATUSES.has(statusCode);
}

export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!headerValue) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return null;
  }

  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1000;
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isNaN(parsedDate)) {
    return null;
  }

  return Math.max(0, parsedDate - nowMs);
}

export function computeRetryDelayMs(options: {
  readonly attempt: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly retryAfterHeader?: string | null | undefined;
  readonly nowMs?: number;
  readonly random?: () => number;
}): number {
  const baseDelayMs = options.baseDelayMs ?? 1000;
  const maxDelayMs = options.maxDelayMs ?? 60_000;
  const random = options.random ?? Math.random;

  const retryAfterMs = parseRetryAfterMs(options.retryAfterHeader, options.nowMs);
  if (retryAfterMs !== null) {
    return Math.min(maxDelayMs, Math.max(0, retryAfterMs));
  }

  const safeAttempt = Math.max(1, options.attempt);
  const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** (safeAttempt - 1));
  const jitter = Math.round(exponential * 0.25 * random());

  return Math.min(maxDelayMs, exponential + jitter);
}
