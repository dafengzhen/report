import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ReportRecord, Transport } from '../index.js';

import { createReporter, filter, minLevel, rateLimit, redact, sample } from '../index.js';

const event: ReportRecord = { id: 'id', name: 'event', timestamp: 0, type: 'event' };

describe('processors', () => {
  it('skips reports rejected by an async predicate before running later processors', async () => {
    const transport = vi.fn<Transport>();
    const random = vi.fn<() => number>(() => 0.2);
    const reporter = createReporter({
      processors: [filter(async (record) => record.name === 'keep'), sample(0.5, random)],
      transport,
    });

    await expect(reporter.event('drop')).resolves.toMatchObject({
      reason: 'filtered',
      status: 'skipped',
    });
    expect(random).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();

    await expect(reporter.event('keep')).resolves.toMatchObject({ status: 'sent' });
    expect(transport).toHaveBeenCalledOnce();
  });

  it('handles sampling boundaries without drawing a random value', () => {
    const random = vi.fn<() => number>(() => 0.5);

    expect(sample(0, random)(event)).toBeNull();
    expect(sample(1, random)(event)).toBe(event);
    expect(random).not.toHaveBeenCalled();
    expect(sample(0.5, random)(event)).toBeNull();
    for (const rate of [-1, 2, NaN, Infinity]) {
      expect(() => sample(rate)).toThrow(RangeError);
    }
  });

  it('masks nested fields in data and context without mutating shared input', async () => {
    const transport = vi.fn<Transport>();
    const reporter = createReporter({
      processors: [redact(['authorization', 'token'])],
      transport,
    });
    const headers = { Authorization: 'secret', contentType: 'application/json' };
    const data = { requests: [{ headers }], token: 'secret' };

    await reporter.event('request', { context: { headers }, data });

    const maskedHeaders = { Authorization: '[REDACTED]', contentType: 'application/json' };
    expect(transport).toHaveBeenCalledWith([
      expect.objectContaining({
        context: { headers: maskedHeaders },
        data: { requests: [{ headers: maskedHeaders }], token: '[REDACTED]' },
      }),
    ]);
    expect(data.token).toBe('secret');
    expect(headers.Authorization).toBe('secret');
  });

  it('handles circular references and preserves own __proto__ fields as data', async () => {
    const data: Record<string, unknown> = { ['__proto__']: { token: 'secret' } };
    data.self = data;

    const outgoing = await redact(['token'])({ ...event, data });
    const output = outgoing?.data as typeof data;

    expect(output.self).toBe(output);
    expect(Object.getPrototypeOf(output)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(output, '__proto__')?.value).toEqual({
      token: '[REDACTED]',
    });
  });

  it('filters logs below the minimum while passing events and errors', async () => {
    const transport = vi.fn<Transport>();
    const reporter = createReporter({ processors: [minLevel('warn')], transport });

    await expect(reporter.log('debug', 'debug')).resolves.toMatchObject({ reason: 'filtered' });
    await expect(reporter.log('info', 'info')).resolves.toMatchObject({ reason: 'filtered' });
    await reporter.log('warn', 'warn');
    await reporter.log('error', 'error');
    await reporter.log('fatal', 'fatal');
    await reporter.event('checkout');
    await reporter.error(new Error('checkout failed'));

    expect(transport.mock.calls.map(([records]) => records[0])).toMatchObject([
      { level: 'warn', type: 'log' },
      { level: 'error', type: 'log' },
      { level: 'fatal', type: 'log' },
      { type: 'event' },
      { level: 'error', type: 'error' },
    ]);
  });
});

describe('rate limit', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('caps concurrent reports and opens a new window at the time boundary', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const transport = vi.fn<Transport>();
    const reporter = createReporter({
      processors: [
        filter((record) => record.name !== 'ignored'),
        rateLimit({ maxReports: 2, windowMs: 1000 }),
      ],
      transport,
    });

    await reporter.event('ignored');
    const results = await Promise.all([
      reporter.event('first'),
      reporter.event('second'),
      reporter.event('third'),
    ]);
    expect(results).toMatchObject([
      { status: 'sent' },
      { status: 'sent' },
      { reason: 'filtered', status: 'skipped' },
    ]);

    vi.setSystemTime(999);
    await expect(reporter.event('too soon')).resolves.toMatchObject({ reason: 'filtered' });
    vi.setSystemTime(1000);
    await expect(reporter.event('next window')).resolves.toMatchObject({ status: 'sent' });
    expect(transport.mock.calls.map(([records]) => records[0]?.name)).toEqual([
      'first',
      'second',
      'next window',
    ]);
  });

  it('opens a new window if the clock moves backwards', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const reporter = createReporter({
      processors: [rateLimit({ maxReports: 1, windowMs: 1000 })],
      transport() {},
    });

    await expect(reporter.event('first')).resolves.toMatchObject({ status: 'sent' });
    vi.setSystemTime(0);
    await expect(reporter.event('after clock change')).resolves.toMatchObject({ status: 'sent' });
  });

  it('rejects invalid limits and window durations', () => {
    for (const value of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => rateLimit({ maxReports: value, windowMs: 1000 })).toThrow(RangeError);
      expect(() => rateLimit({ maxReports: 1, windowMs: value })).toThrow(RangeError);
    }
  });
});
