import type { Processor } from '../core/types.js';

export interface RateLimitOptions {
  maxReports: number;
  windowMs: number;
}

/** Caps reports admitted by this processor instance in each fixed time window. */
export function rateLimit({ maxReports, windowMs }: RateLimitOptions): Processor {
  if (!Number.isSafeInteger(maxReports) || maxReports < 1) {
    throw new RangeError('Maximum reports must be a positive safe integer.');
  }
  if (!Number.isSafeInteger(windowMs) || windowMs < 1) {
    throw new RangeError('Rate limit window must be a positive safe integer in milliseconds.');
  }

  let windowStart: number | undefined;
  let admitted = 0;

  return (record) => {
    const now = Date.now();
    if (windowStart === undefined || now < windowStart || now - windowStart >= windowMs) {
      windowStart = now;
      admitted = 0;
    }

    if (admitted >= maxReports) {
      return null;
    }
    admitted += 1;
    return record;
  };
}
