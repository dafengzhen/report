import type { Transport } from '../core/types.js';
import type { HttpTransportOptions } from './json.js';

import { assertUrl, checkStatus, jsonHeaders } from './json.js';

export type FetchLike = (url: string, request: FetchRequest) => Promise<{ status: number }>;

export interface FetchOptions extends HttpTransportOptions {
  credentials?: FetchRequest['credentials'];
  fetch?: FetchLike;
  keepalive?: boolean;
  method?: string;
}

export interface FetchRequest {
  body: string;
  credentials?: 'include' | 'omit' | 'same-origin';
  headers: Record<string, string>;
  keepalive?: boolean;
  method: string;
}

export function fetchTransport(url: string, options: FetchOptions = {}): Transport {
  assertUrl(url);
  const {
    credentials,
    fetch,
    headers,
    keepalive,
    method = 'POST',
    serialize = JSON.stringify,
  } = options;

  return async (records) => {
    const send = fetch ?? getFetch();
    const response = await send(url, {
      body: serialize(records),
      headers: jsonHeaders(headers),
      method,
      ...(credentials === undefined ? {} : { credentials }),
      ...(keepalive === undefined ? {} : { keepalive }),
    });
    checkStatus(response.status);
  };
}

function getFetch(): FetchLike {
  const fetch = (globalThis as { fetch?: FetchLike }).fetch;
  if (typeof fetch !== 'function') {
    throw new Error('fetch is unavailable. Pass a fetch implementation to fetchTransport.');
  }
  return fetch.bind(globalThis);
}
