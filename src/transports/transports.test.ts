import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FetchLike, SendBeaconLike, WechatRequestLike } from '../index.js';

import {
  beaconTransport,
  createReporter,
  fetchTransport,
  HttpTransportError,
  limitTransportConcurrency,
  retryTransport,
  wechatTransport,
} from '../index.js';

const url = 'https://example.com/reports';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('fetch transport', () => {
  it('uses the runtime fetch and sends an array even for a single report', async () => {
    const reporter = createReporter({
      transport: fetchTransport(url, { credentials: 'include', keepalive: true }),
    });
    const fetch = vi.fn<FetchLike>(async () => ({ status: 201 }));
    vi.stubGlobal('fetch', fetch);

    await expect(reporter.event('opened')).resolves.toMatchObject({ status: 'sent' });
    expect(fetch.mock.contexts[0]).toBe(globalThis);
    const [endpoint, request] = fetch.mock.calls[0]!;
    expect(endpoint).toBe(url);
    expect(request).toMatchObject({
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      keepalive: true,
      method: 'POST',
    });
    expect(JSON.parse(request.body)).toMatchObject([{ name: 'opened' }]);
  });

  it('customizes batch serialization and headers and fails on non-2xx responses', async () => {
    const fetch = vi.fn<FetchLike>(async () => ({ status: 503 }));
    const reporter = createReporter({
      batch: {},
      transport: fetchTransport(url, {
        fetch,
        headers: () => ({ 'Content-Type': 'text/plain' }),
        method: 'PUT',
        serialize: (records) => records.map(({ name }) => name).join(','),
      }),
    });

    const reports = [reporter.event('first'), reporter.event('second')];
    await expect(reporter.flush()).rejects.toMatchObject({
      message: 'Report request failed with HTTP 503.',
      status: 503,
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(url, {
      body: 'first,second',
      headers: { 'content-type': 'text/plain' },
      method: 'PUT',
    });
    await expect(Promise.all(reports)).resolves.toMatchObject([
      { status: 'failed' },
      { status: 'failed' },
    ]);
  });
});

describe('WeChat transport', () => {
  it('uses wx.request with its receiver and waits for a successful response', async () => {
    const reporter = createReporter({ transport: wechatTransport(url) });
    const request = vi.fn<WechatRequestLike>();
    const runtime = { request };
    vi.stubGlobal('wx', runtime);

    const report = reporter.event('opened', { data: { count: 1 } });
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(request.mock.contexts[0]).toBe(runtime);
    const [options] = request.mock.calls[0]!;
    expect(options).toMatchObject({
      header: { 'content-type': 'application/json' },
      method: 'POST',
      url,
    });
    expect(JSON.parse(options.data)).toMatchObject([{ data: { count: 1 }, name: 'opened' }]);
    options.success({ statusCode: 204 });

    await expect(report).resolves.toMatchObject({ status: 'sent' });
  });

  it('treats HTTP errors delivered to success and network errors as failures', async () => {
    const request = vi
      .fn<WechatRequestLike>()
      .mockImplementationOnce(({ success }) => success({ statusCode: 503 }))
      .mockImplementationOnce(({ fail }) => fail({ errMsg: 'request:fail timeout' }));
    const reporter = createReporter({ transport: wechatTransport(url, { request }) });

    await expect(reporter.event('http_error')).resolves.toMatchObject({
      error: new HttpTransportError(503),
      status: 'failed',
    });
    await expect(reporter.event('network_error')).resolves.toMatchObject({
      error: new Error('request:fail timeout'),
      status: 'failed',
    });
  });

  it('passes request options through while flushing a batch', async () => {
    const request = vi.fn<WechatRequestLike>(({ success }) => success({ statusCode: 201 }));
    const reporter = createReporter({
      batch: { maxSize: 3 },
      transport: wechatTransport(url, {
        headers: () => ({
          Authorization: 'Bearer token',
          'Content-Type': 'application/vnd.report+json',
        }),
        method: 'PUT',
        request,
        timeout: 2000,
      }),
    });

    const reports = [reporter.event('first'), reporter.event('second')];
    expect(request).not.toHaveBeenCalled();
    await reporter.flush();

    expect(request).toHaveBeenCalledOnce();
    const [options] = request.mock.calls[0]!;
    expect(options).toMatchObject({
      header: { authorization: 'Bearer token', 'content-type': 'application/vnd.report+json' },
      method: 'PUT',
      timeout: 2000,
      url,
    });
    expect(JSON.parse(options.data)).toMatchObject([{ name: 'first' }, { name: 'second' }]);
    await expect(Promise.all(reports)).resolves.toMatchObject([
      { status: 'sent' },
      { status: 'sent' },
    ]);
  });
});

describe('transport composition', () => {
  it('retries the same batch while leaving the next WeChat batch queued', async () => {
    vi.useFakeTimers();
    const request = vi.fn<WechatRequestLike>();
    const reporter = createReporter({
      batch: { maxSize: 2 },
      transport: limitTransportConcurrency(
        retryTransport(wechatTransport(url, { request }), { delayMs: 750 }),
      ),
    });
    const reports = ['first', 'second', 'third'].map((name) => reporter.event(name));
    const flushing = reporter.flush();

    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledOnce();
    const [first] = request.mock.calls[0]!;
    expect(JSON.parse(first.data)).toMatchObject([{ name: 'first' }, { name: 'second' }]);
    first.fail({ errMsg: 'request:fail timeout' });

    await vi.advanceTimersByTimeAsync(749);
    expect(request).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    const [retry] = request.mock.calls[1]!;
    expect(retry.data).toBe(first.data);
    expect(request).toHaveBeenCalledTimes(2);
    retry.success({ statusCode: 204 });

    await vi.advanceTimersByTimeAsync(0);
    const [next] = request.mock.calls[2]!;
    expect(JSON.parse(next.data)).toMatchObject([{ name: 'third' }]);
    next.success({ statusCode: 204 });
    await flushing;
    await expect(Promise.all(reports)).resolves.toMatchObject([
      { status: 'sent' },
      { status: 'sent' },
      { status: 'sent' },
    ]);
  });

  it.each([400, 408, 429, 503])('applies the default retry policy to HTTP %s', async (status) => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue({ status });
    const reporter = createReporter({
      transport: retryTransport(fetchTransport(url, { fetch }), { delayMs: 0 }),
    });

    const outcome = await reporter.event('opened');
    expect(outcome).toMatchObject({ error: new HttpTransportError(status), status: 'failed' });
    expect(outcome).toHaveProperty('error', expect.any(HttpTransportError));
    expect(fetch).toHaveBeenCalledTimes(status === 400 ? 1 : 2);
  });

  it('continues queued deliveries after a failure at a configurable concurrency', async () => {
    const request = vi.fn<WechatRequestLike>();
    const reporter = createReporter({
      transport: limitTransportConcurrency(wechatTransport(url, { request }), 2),
    });
    const reports = ['first', 'second', 'third', 'fourth'].map((name) => reporter.event(name));
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    request.mock.calls[0]![0].success({ statusCode: 400 });
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    request.mock.calls[1]![0].success({ statusCode: 204 });
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(4));
    request.mock.calls[2]![0].success({ statusCode: 204 });
    request.mock.calls[3]![0].success({ statusCode: 204 });

    expect(request.mock.calls.map(([{ data }]) => JSON.parse(data)[0].name)).toEqual([
      'first',
      'second',
      'third',
      'fourth',
    ]);
    await expect(Promise.all(reports)).resolves.toMatchObject([
      { status: 'failed' },
      { status: 'sent' },
      { status: 'sent' },
      { status: 'sent' },
    ]);
  });
});

describe('beacon transport', () => {
  it('uses browser acceptance as the delivery result', async () => {
    const sendBeacon = vi.fn<SendBeaconLike>().mockReturnValueOnce(true).mockReturnValueOnce(false);
    const navigator = { sendBeacon };
    vi.stubGlobal('navigator', navigator);
    const reporter = createReporter({ transport: beaconTransport(url) });

    await expect(reporter.event('accepted')).resolves.toMatchObject({ status: 'sent' });
    await expect(reporter.event('rejected')).resolves.toMatchObject({ status: 'failed' });
    expect(sendBeacon.mock.contexts[0]).toBe(navigator);
    expect(JSON.parse(sendBeacon.mock.calls[0]![1])).toMatchObject([{ name: 'accepted' }]);
  });
});

it('reports unavailable runtimes when a report is sent and validates URLs on construction', async () => {
  vi.stubGlobal('fetch', undefined);
  vi.stubGlobal('navigator', undefined);
  vi.stubGlobal('wx', undefined);

  for (const [factory, error] of [
    [fetchTransport, /fetch is unavailable/],
    [beaconTransport, /sendBeacon is unavailable/],
    [wechatTransport, /wx.request is unavailable/],
  ] as const) {
    expect(() => factory(' ')).toThrow(TypeError);
    const reporter = createReporter({ transport: factory(url) });
    await expect(reporter.event('opened')).resolves.toMatchObject({
      error: expect.objectContaining({ message: expect.stringMatching(error) }),
      status: 'failed',
    });
  }
});
