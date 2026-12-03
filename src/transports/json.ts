import type { ReportRecord } from '../core/types.js';

export interface HttpTransportOptions extends JsonTransportOptions {
  headers?: (() => Record<string, string>) | Record<string, string>;
}

export interface JsonTransportOptions {
  /** Defaults to serializing the array of records as JSON. */
  serialize?: (records: readonly ReportRecord[]) => string;
}

export class HttpTransportError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Report request failed with HTTP ${status}.`);
    this.name = 'HttpTransportError';
    this.status = status;
  }
}

export function assertUrl(url: string): void {
  if (typeof url !== 'string' || url.trim() === '') {
    throw new TypeError('A transport URL must be a non-empty string.');
  }
}

export function checkStatus(status: number): void {
  if (!(status >= 200 && status < 300)) {
    throw new HttpTransportError(status);
  }
}

export function jsonHeaders(headers: HttpTransportOptions['headers']): Record<string, string> {
  const values = typeof headers === 'function' ? headers() : headers;
  return Object.fromEntries([
    ['content-type', 'application/json'],
    ...Object.entries(values ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
  ]);
}
