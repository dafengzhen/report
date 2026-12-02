import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Transport } from '../index.js';

import { createReporter } from '../index.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('report delivery', () => {
  it('sends a full batch and times the remainder from the first record to enter it', async () => {
    vi.useFakeTimers();
    const transport = vi.fn<Transport>();
    const reporter = createReporter({ batch: { intervalMs: 100, maxSize: 3 }, transport });

    const first = reporter.event('first');
    await vi.advanceTimersByTimeAsync(50);
    expect(transport).not.toHaveBeenCalled();

    const full = [
      first,
      reporter.log('info', 'Second'),
      reporter.send({ name: 'third', type: 'custom' }),
    ];
    await expect(Promise.all(full)).resolves.toMatchObject(full.map(() => ({ status: 'sent' })));
    expect(transport).toHaveBeenCalledOnce();

    const remainder = reporter.event('remainder');
    await vi.advanceTimersByTimeAsync(80);
    const last = reporter.event('last');
    await vi.advanceTimersByTimeAsync(19);
    expect(transport).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);

    expect(transport.mock.calls.map(([records]) => records.map(({ name }) => name))).toEqual([
      ['first', 'log', 'third'],
      ['remainder', 'last'],
    ]);
    await expect(Promise.all([remainder, last])).resolves.toMatchObject([
      { status: 'sent' },
      { status: 'sent' },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for async processing and excludes submissions made after flush', async () => {
    vi.useFakeTimers();
    const before = deferred();
    const after = deferred();
    const transport = vi.fn<Transport>();
    const reporter = createReporter({
      batch: {},
      processors: [
        async (record) => {
          await (record.name === 'before' ? before.promise : after.promise);
          return record;
        },
      ],
      transport,
    });

    const earlier = reporter.event('before');
    const flush = reporter.flush();
    const later = reporter.event('after');
    before.resolve();

    await flush;
    await expect(earlier).resolves.toMatchObject({ status: 'sent' });
    expect(transport.mock.calls.map(([records]) => records.map(({ name }) => name))).toEqual([
      ['before'],
    ]);

    after.resolve();
    await reporter.close();
    await expect(later).resolves.toMatchObject({ status: 'sent' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drains concurrently without double sending and reports a failed in-flight batch', async () => {
    const firstRequest = deferred();
    const transport = vi.fn<Transport>().mockReturnValueOnce(firstRequest.promise);
    const reporter = createReporter({ batch: { maxSize: 2 }, transport });

    const first = reporter.event('first');
    const second = reporter.event('second');
    const third = reporter.event('third');
    const flushes = Promise.allSettled([reporter.flush(), reporter.flush()]);

    await expect(third).resolves.toMatchObject({ status: 'sent' });
    expect(transport.mock.calls.map(([records]) => records.map(({ name }) => name))).toEqual([
      ['first', 'second'],
      ['third'],
    ]);
    const error = new Error('request failed');
    firstRequest.reject(error);

    await expect(flushes).resolves.toEqual([
      { reason: error, status: 'rejected' },
      { reason: error, status: 'rejected' },
    ]);
    await expect(Promise.all([first, second])).resolves.toMatchObject([
      { error, status: 'failed' },
      { error, status: 'failed' },
    ]);

    const next = reporter.event('next');
    await reporter.flush();
    await expect(next).resolves.toMatchObject({ status: 'sent' });
  });

  it('validates batch configuration at creation', () => {
    const transport = vi.fn<Transport>();
    expect(() => createReporter({ batch: { maxSize: 0 }, transport })).toThrow(RangeError);
    expect(() => createReporter({ batch: { intervalMs: 2 ** 31 }, transport })).toThrow(RangeError);
  });

  it('still dispatches valid reports when another report fails processing during flush', async () => {
    const error = new Error('invalid report');
    const transport = vi.fn<Transport>();
    const reporter = createReporter({
      batch: {},
      processors: [
        (record) => {
          if (record.name === 'invalid') {
            throw error;
          }
          return record;
        },
      ],
      transport,
    });

    const reports = [reporter.event('invalid'), reporter.event('valid')];
    await expect(reporter.flush()).rejects.toBe(error);
    expect(transport).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ name: 'valid' })]);
    await expect(Promise.all(reports)).resolves.toMatchObject([
      { error, status: 'failed' },
      { status: 'sent' },
    ]);
    await expect(reporter.flush()).resolves.toBeUndefined();
  });
});

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, reject, resolve };
}
