import type { Transport } from '../core/types.js';
import type { HttpTransportOptions } from './json.js';

import { assertUrl, checkStatus, jsonHeaders } from './json.js';

export interface WechatOptions extends HttpTransportOptions {
  method?: WechatRequest['method'];
  request?: WechatRequestLike;
  /** Defaults to the Mini Program's request timeout. */
  timeout?: number;
}

export interface WechatRequest {
  data: string;
  fail: (error: { errMsg: string }) => void;
  header: Record<string, string>;
  method: 'CONNECT' | 'DELETE' | 'GET' | 'HEAD' | 'OPTIONS' | 'POST' | 'PUT' | 'TRACE';
  success: (response: { statusCode: number }) => void;
  timeout?: number;
  url: string;
}

export type WechatRequestLike = (options: WechatRequest) => void;

declare const wx: { request?: WechatRequestLike } | undefined;

export function wechatTransport(url: string, options: WechatOptions = {}): Transport {
  assertUrl(url);
  const { headers, method = 'POST', request, serialize = JSON.stringify, timeout } = options;

  return async (records) => {
    const send = request ?? getWechatRequest();
    const status = await new Promise<number>((resolve, reject) => {
      send({
        data: serialize(records),
        fail: ({ errMsg }) => reject(new Error(errMsg)),
        header: jsonHeaders(headers),
        method,
        success: ({ statusCode }) => resolve(statusCode),
        ...(timeout === undefined ? {} : { timeout }),
        url,
      });
    });
    checkStatus(status);
  };
}

function getWechatRequest(): WechatRequestLike {
  const runtime = typeof wx === 'undefined' ? undefined : wx;
  if (typeof runtime?.request !== 'function') {
    throw new Error('wx.request is unavailable. Pass a request implementation to wechatTransport.');
  }
  return runtime.request.bind(runtime);
}
