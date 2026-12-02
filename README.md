# @dafengzhen/report

[![GitHub License](https://img.shields.io/github/license/dafengzhen/report?color=blue)](https://github.com/dafengzhen/report)
[![npm version](https://img.shields.io/npm/v/@dafengzhen/report)](https://www.npmjs.com/package/@dafengzhen/report)

[中文](./README.zh.md)

A lightweight TypeScript library for reporting events, logs, and errors in browsers, Node.js, and WeChat Mini Programs.

```sh
npm install @dafengzhen/report
```

## Quick start

```ts
import { createReporter, fetchTransport, minLevel, redact } from '@dafengzhen/report';

const reporter = createReporter({
  context: { service: 'storefront' },
  processors: [minLevel('info'), redact(['token', 'authorization'])],
  transport: fetchTransport('https://example.com/reports'),
});

const result = await reporter.event('checkout_started', { data: { cartSize: 2 } });
if (result.status === 'failed') {
  console.error(result.error);
}
```

## Submitting reports

```ts
const checkout = reporter.child({ context: { requestId: 'req-123' }, tags: ['checkout'] });

await checkout.event('cart_loaded', { data: { cartSize: 2 } });
await checkout.log('warn', 'Payment is slow', { data: { elapsedMs: 1500 } });
await checkout.error(new Error('Card declined'), { name: 'payment_declined' });
await checkout.send({ name: 'inventory_snapshot', type: 'custom', data: { remaining: 4 } });
```

- Every submission accepts `data`, `context`, and `tags`. Context merges from the root through each child and then the submission, with the last value winning for each key. Tags are deduplicated in the same order. Child scopes share the root reporter's processors, batching, and lifecycle.
- Each record has `id`, `timestamp` (Unix milliseconds), `type`, and `name`. Logs have a `level` and `message`. Errors have a `level` and normalized `error`. The default names for logs and errors are `log` and `error`. Set `name` in the options to override them. Set `app` or `environment` on the reporter to include it in every record.
- Submissions resolve to `sent`, `skipped`, or `failed`. Skips include a `reason` (`filtered`, `disabled`, or `closed`). Failures include an `error`. Set `onResult(result)` to observe outcomes independently of delivery. `setEnabled(false)` pauses new submissions and `setEnabled(true)` resumes them until the reporter is closed.

## Batching and shutdown

```ts
const reporter = createReporter({
  batch: { intervalMs: 1000, maxSize: 10 },
  transport: fetchTransport('https://example.com/reports'),
});

const submissions = [reporter.event('checkout_started'), reporter.log('info', 'Cart loaded')];
await reporter.flush();
const results = await Promise.all(submissions);
```

- With `batch` omitted, the transport receives one record per call. Set `batch: {}` to send up to ten reports together, with a one-second timer starting when the first record enters the batch. Submissions settle after their batch is delivered.
- `flush()` waits for submissions pending when called, including records still in processors and batches already in flight. `close()` stops accepting submissions immediately and drains the same pending work. Concurrent calls to `close()` share one promise.
- Both `flush()` and `close()` wait for those submissions to settle, then reject with the first failed submission's error. Earlier completed failures remain available through their individual results or `onResult`.

## Processors

Processors run in the configured order for each report. Return a record to continue or `null` to stop. You can also return a promise. Place `redact()` after processors that add fields to `data` or `context`.

| Processor                             | Behavior                                                                                                                                 |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `filter(predicate)`                   | Keeps reports for which the predicate returns `true`.                                                                                    |
| `minLevel(level)`                     | Filters logs below the given level, ordered `debug`, `info`, `warn`, `error`, `fatal`.                                                   |
| `redact(fields)`                      | Masks case-insensitive field matches in plain objects and arrays in `data` and `context`.                                                |
| `sample(rate)`                        | Independently keeps reports with a probability from `0` to `1`.                                                                          |
| `rateLimit({ maxReports, windowMs })` | Allows up to `maxReports` per fixed window starting with the first report at this processor. Create one processor per independent quota. |

## Transports

Built-in transports send JSON arrays, including single-report requests. Use `serialize(records)` in the transport options to match your endpoint's payload format.

- `fetchTransport(url, options?)` uses `fetch` in browsers or Node.js. It defaults to `POST` with JSON and accepts `headers`, `method`, `credentials`, `keepalive`, and an injected `fetch`.
- `wechatTransport(url, options?)` uses `wx.request`. Provide the Mini Program's configured HTTPS endpoint. It defaults to `POST` with JSON and accepts `headers`, `method`, `timeout` in milliseconds, and an injected `request`.
- `beaconTransport(url, options?)` uses `navigator.sendBeacon`. A `sent` result means the browser accepted the payload for delivery.

For a custom transport, pass a function that receives a non-empty array of records. The function may return `void` or a promise and can throw or reject to fail the batch.

```ts
const reporter = createReporter({
  transport: (records) => {
    for (const record of records) console.info(record.name, record.data);
  },
});
```

## License

[MIT](./LICENSE)
