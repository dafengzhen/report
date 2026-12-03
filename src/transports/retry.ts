import type { Transport } from '../core/types.js';

import { HttpTransportError } from './json.js';

export interface RetryTransportOptions {
  /** Time between attempts. Defaults to 500 milliseconds. */
  delayMs?: number;
  /** Includes the initial attempt. Defaults to two attempts. */
  maxAttempts?: number;
  /** Receives the error and the 1-based number of the failed attempt. */
  shouldRetry?: (error: unknown, attempt: number) => boolean;
}

export function retryTransport(
  transport: Transport,
  options: RetryTransportOptions = {},
): Transport {
  const { delayMs = 500, maxAttempts = 2, shouldRetry = isRetryable } = options;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError('maxAttempts must be a positive safe integer.');
  }
  if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 2_147_483_647) {
    throw new RangeError('delayMs must be an integer from 0 to 2147483647.');
  }

  return async (records) => {
    for (let attempt = 1; ; attempt++) {
      try {
        await transport(records);
        return;
      } catch (error) {
        if (attempt >= maxAttempts || !shouldRetry(error, attempt)) {
          throw error;
        }
        if (delayMs > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }
  };
}

function isRetryable(error: unknown): boolean {
  if (error instanceof HttpTransportError) {
    const { status } = error;
    return status === 408 || status === 429 || (status >= 500 && status < 600);
  }
  return true;
}
