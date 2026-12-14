import { ModelProviderError, type FetchLike, type LlmProviderName } from '../types.js';

export function isRetryableHttpStatus(statusCode: number): boolean {
  return statusCode === 408 || statusCode === 429 || statusCode >= 500;
}

/**
 * Performs a timeout-guarded JSON POST request and normalizes HTTP/network failures
 * into retry-classified ModelProviderError instances without leaking credentials.
 */
export async function postJsonWithTimeout<TResponse>(input: {
  readonly provider: LlmProviderName;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly timeoutMs: number;
  readonly fetchFn: FetchLike;
  readonly redactSecret?: string | undefined;
}): Promise<TResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);

  let response: Response;
  try {
    response = await input.fetchFn(input.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...input.headers,
      },
      body: JSON.stringify(input.body),
      signal: controller.signal,
    });
  } catch (error: unknown) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    const safeMsg = input.redactSecret
      ? rawMsg.replaceAll(input.redactSecret, '[REDACTED]')
      : rawMsg;
    throw new ModelProviderError(`${input.provider} request failed: ${safeMsg}`, {
      provider: input.provider,
      retryable: true,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const rawErrText = await response.text().catch(() => '');
    const safeErrText = input.redactSecret
      ? rawErrText.replaceAll(input.redactSecret, '[REDACTED]')
      : rawErrText;
    const summary = safeErrText.slice(0, 300).trim();
    throw new ModelProviderError(
      `${input.provider} HTTP ${response.status}${summary ? `: ${summary}` : ''}`,
      {
        provider: input.provider,
        retryable: isRetryableHttpStatus(response.status),
        statusCode: response.status,
      },
    );
  }

  try {
    return (await response.json()) as TResponse;
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ModelProviderError(`${input.provider} returned invalid JSON body: ${reason}`, {
      provider: input.provider,
      retryable: true,
      statusCode: response.status,
    });
  }
}
