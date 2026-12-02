import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FetchLike, SendBeaconLike, WechatRequestLike } from '../index.js';

import { beaconTransport, createReporter, fetchTransport, wechatTransport } from '../index.js';

const url = 'https://example.com/reports';

afterEach(() => {
  vi.unstubAllGlobals();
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
    await expect(reporter.flush()).rejects.toThrow('Report request failed with HTTP 503.');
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
      error: new Error('Report request failed with HTTP 503.'),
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
