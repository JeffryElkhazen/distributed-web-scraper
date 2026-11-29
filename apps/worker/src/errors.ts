import { encodeRetryAfterError } from '@scraper/queue';

export class RetryableFetchError extends Error {
  readonly statusCode: number | undefined;
  readonly retryAfter: string | undefined;

  constructor(
    message: string,
    options: {
      readonly statusCode?: number | undefined;
      readonly retryAfter?: string | undefined;
    } = {},
  ) {
    super(encodeRetryAfterError(message, options.retryAfter));
    this.name = 'RetryableFetchError';
    this.statusCode = options.statusCode;
    this.retryAfter = options.retryAfter;
  }
}

export class PermanentFetchError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'PermanentFetchError';
    this.statusCode = statusCode;
  }
}
