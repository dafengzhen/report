import { describe, expect, it, vi } from 'vitest';

import type { Processor, Transport } from '../index.js';

import { createReporter, normalizeError } from '../index.js';

describe('reporter', () => {
  it('ships typed event, log, error, and custom records', async () => {
    const transport = vi.fn<Transport>();
    const reporter = createReporter({ app: { name: 'store' }, environment: 'test', transport });

    const event = await reporter.event('opened', { data: { count: 1 } });
    await reporter.log('warn', 'Slow checkout');
    await reporter.error(new Error('Declined'), { level: 'fatal', name: 'payment_declined' });
    await reporter.send({ name: 'custom', type: 'custom' });

    expect(transport.mock.calls.map(([records]) => records[0])).toMatchObject([
      {
        app: { name: 'store' },
        data: { count: 1 },
        environment: 'test',
        name: 'opened',
        type: 'event',
      },
      { level: 'warn', message: 'Slow checkout', name: 'log', type: 'log' },
      {
        error: { message: 'Declined', name: 'Error' },
        level: 'fatal',
        name: 'payment_declined',
        type: 'error',
      },
      { name: 'custom', type: 'custom' },
    ]);
    expect(event).toEqual({ id: transport.mock.calls[0]?.[0][0]?.id, status: 'sent' });
    expect(transport.mock.calls[0]?.[0][0]?.timestamp).toBeGreaterThan(0);
  });

  it('merges scoped context and tags without mutating siblings or source values', async () => {
    const transport = vi.fn<Transport>();
    const tags = ['app'];
    const defaults = { region: 'default', version: 1 };
    const reporter = createReporter({ context: defaults, tags, transport });
    const child = reporter.child({
      context: { region: 'child', requestId: 'r1' },
      tags: ['child'],
    });
    tags.push('later');
    defaults.version = 2;

    await child.event('scoped', { context: { region: 'event' }, tags: ['child', 'event'] });
    await child.child({ context: { requestId: 'r2' } }).event('nested');
    await reporter.event('root');

    expect(transport.mock.calls.map(([records]) => records[0])).toMatchObject([
      {
        context: { region: 'event', requestId: 'r1', version: 1 },
        tags: ['app', 'child', 'event'],
      },
      { context: { region: 'child', requestId: 'r2', version: 1 }, tags: ['app', 'child'] },
      { context: { region: 'default', version: 1 }, tags: ['app'] },
    ]);
  });

  it('runs a fixed processor chain in order and retains the report identity', async () => {
    const transport = vi.fn<Transport>();
    const processors: Processor[] = [
      (record) => ({ ...record, id: 'rewritten', name: `store.${record.name}` }),
      async (record) => ({ ...record, name: `${record.name}.v1`, timestamp: 0 }),
    ];
    const reporter = createReporter({ processors, transport });
    processors.push(() => null);

    const outcome = await reporter.event('opened');
    const record = transport.mock.calls[0]?.[0][0];
    expect(record).toMatchObject({ name: 'store.opened.v1', type: 'event' });
    expect(record?.timestamp).toBeGreaterThan(0);
    expect(record?.id).not.toBe('rewritten');
    expect(outcome).toEqual({ id: record?.id, status: 'sent' });
  });

  it('returns failed outcomes for invalid names and isolates observer failures', async () => {
    const transport = vi.fn<Transport>();
    const onResult = vi.fn<() => Promise<void>>(async () => {
      throw new Error('observer');
    });
    const reporter = createReporter({ onResult, transport });

    const outcome = await reporter.log('info', 'Started', { name: ' ' });
    expect(outcome).toMatchObject({
      error: new TypeError('Report name must be a non-empty string.'),
      status: 'failed',
    });
    expect(onResult).toHaveBeenCalledWith(outcome);
    expect(transport).not.toHaveBeenCalled();
  });

  it('shares pause and close state across child scopes and drains work already accepted', async () => {
    const transport = vi.fn<Transport>();
    const reporter = createReporter({ batch: {}, enabled: false, transport });
    const child = reporter.child({ tags: ['scope'] });
    await expect(child.event('disabled')).resolves.toEqual({
      reason: 'disabled',
      status: 'skipped',
    });

    reporter.setEnabled(true);
    const pending = child.event('accepted');
    reporter.setEnabled(false);
    const closed = reporter.close();
    expect(reporter.close()).toBe(closed);
    await expect(reporter.event('closed')).resolves.toEqual({
      reason: 'closed',
      status: 'skipped',
    });
    await closed;

    await expect(pending).resolves.toMatchObject({ status: 'sent' });
    expect(transport).toHaveBeenCalledWith([
      expect.objectContaining({ name: 'accepted', tags: ['scope'] }),
    ]);
  });

  it('reports processor and transport failures even when thrown values cannot be converted to strings', async () => {
    const reporter = createReporter({
      processors: [
        (record) => {
          if (record.name === 'processor') {
            throw 'processing failed';
          }
          return record;
        },
      ],
      transport() {
        throw Object.create(null);
      },
    });

    await expect(reporter.event('processor')).resolves.toMatchObject({
      error: new Error('processing failed'),
      status: 'failed',
    });
    await expect(reporter.event('transport')).resolves.toMatchObject({
      error: new Error('[Unserializable value]'),
      status: 'failed',
    });
  });

  it('reports context resolution failures and releases capacity for the next submission', async () => {
    const error = new Error('identity unavailable');
    const transport = vi.fn<Transport>();
    const reporter = createReporter({ maxPending: 1, transport });
    const report = reporter.event('first', { resolveContext: () => Promise.reject(error) });

    await expect(reporter.flush()).rejects.toBe(error);
    await expect(report).resolves.toMatchObject({ error, status: 'failed' });
    expect(transport).not.toHaveBeenCalled();
    await expect(reporter.event('next')).resolves.toMatchObject({ status: 'sent' });
  });

  it('normalizes circular error causes and thrown values', () => {
    const root = new Error('root');
    const child = new Error('child', { cause: root });
    root.cause = child;

    expect(normalizeError(root)).toMatchObject({
      cause: { cause: '[Circular error cause]', message: 'child' },
      message: 'root',
    });
    expect(normalizeError({ status: 503 })).toEqual({
      message: '{"status":503}',
      name: 'NonErrorObject',
    });
    expect(normalizeError('offline')).toEqual({ message: 'offline', name: 'NonErrorThrown' });
  });
});
