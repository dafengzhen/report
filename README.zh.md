# @dafengzhen/report

[![GitHub License](https://img.shields.io/github/license/dafengzhen/report?color=blue)](https://github.com/dafengzhen/report)
[![npm version](https://img.shields.io/npm/v/@dafengzhen/report)](https://www.npmjs.com/package/@dafengzhen/report)

[English](./README.md)

轻量的 TypeScript 上报库，适用于浏览器、Node.js 和微信小程序，支持上报事件、日志和错误。

```sh
npm install @dafengzhen/report
```

## 快速开始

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

## 提交上报

```ts
const checkout = reporter.child({ context: { requestId: 'req-123' }, tags: ['checkout'] });

await checkout.event('cart_loaded', { data: { cartSize: 2 } });
await checkout.log('warn', 'Payment is slow', { data: { elapsedMs: 1500 } });
await checkout.error(new Error('Card declined'), { name: 'payment_declined' });
await checkout.send({ name: 'inventory_snapshot', type: 'custom', data: { remaining: 4 } });
```

- 每次提交都可以传入 `data`、`context` 和 `tags`。上下文按根实例、子作用域、单次提交的顺序浅合并，同名字段取最后一个值。标签按相同顺序合并和去重。子作用域共享根实例的处理器、批处理和生命周期。
- 每次提交也可以传入 `resolveContext()`，返回上下文对象或 Promise。返回的字段会在运行处理器前覆盖已合并上下文中的同名字段。操作相关的值应在提交前捕获。函数抛错或 Promise 拒绝时，该次上报返回 `failed`。
- 每条记录包含 `id`、`timestamp`（Unix 时间戳，毫秒）、`type` 和 `name`。日志还有 `level` 和 `message`，错误还有 `level` 和规范化的 `error`。日志和错误的默认名称分别是 `log` 和 `error`，可通过选项中的 `name` 自定义。在实例上设置 `app` 或 `environment` 可将这些字段写入每条记录。
- 提交结果的状态为 `sent`、`skipped` 或 `failed`。跳过结果包含 `reason`（`capacity`、`closed`、`disabled` 或 `filtered`），失败结果包含 `error`。用 `onResult(result)` 观察结果，回调与发送流程独立。`setEnabled(false)` 暂停接收新上报，关闭前可通过 `setEnabled(true)` 恢复。

## 批处理与关闭

```ts
const reporter = createReporter({
  batch: { intervalMs: 1000, maxSize: 10 },
  transport: fetchTransport('https://example.com/reports'),
});

const submissions = [reporter.event('checkout_started'), reporter.log('info', 'Cart loaded')];
await reporter.flush();
const results = await Promise.all(submissions);
```

- 默认每次调用 transport 发送一条记录。设置 `batch: {}` 后，每批最多发送 10 条记录，定时器从首条记录入队开始计时，默认等待 1 秒。批次发送完成后，该批次中各条上报的 Promise 才会返回结果。
- `maxPending` 限制实例及其子作用域中尚未完成的上报数量。解析上下文、执行处理器、等待批处理、排队、发送及重试中的记录都计入上限。达到上限后，新上报立即返回 `skipped`，原因为 `capacity`。默认无上限。
- `flush()` 等待调用时尚未完成的上报，包括正在解析上下文、执行处理器或等待传输的记录。`close()` 立即停止接收新上报，并发送和等待已有上报。重复调用 `close()` 得到同一个 Promise。
- `flush()` 和 `close()` 都会等待本次涉及的上报全部结束，再以第一条失败上报的错误拒绝。此前已结束的失败可通过该次提交的结果或 `onResult` 获取。

## 处理器

处理器按配置顺序处理每条记录。返回记录即可继续，返回 `null` 则跳过上报。处理器也可以返回 Promise。若其他处理器会向 `data` 或 `context` 添加字段，请将 `redact()` 放在它们之后。

| 处理器                                | 用途                                                                                                 |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `filter(predicate)`                   | 保留条件返回 `true` 的上报。                                                                         |
| `minLevel(level)`                     | 过滤低于指定级别的日志。级别从低到高为 `debug`、`info`、`warn`、`error`、`fatal`。                   |
| `redact(fields)`                      | 在 `data` 和 `context` 的普通对象及数组中按字段名脱敏，忽略大小写。                                  |
| `sample(rate)`                        | 以 `0` 到 `1` 的概率独立保留每条上报。                                                               |
| `rateLimit({ maxReports, windowMs })` | 第一条上报进入处理器时开启固定窗口，每个窗口最多放行 `maxReports` 条。需要独立配额时分别创建处理器。 |

## 传输方式

内置 transport 始终发送 JSON 数组，单条上报也使用相同格式。可通过 transport 选项中的 `serialize(records)` 适配接收端。

- `fetchTransport(url, options?)` 在浏览器和 Node.js 中使用 `fetch`，默认以 `POST` 发送 JSON，支持 `headers`、`method`、`credentials`、`keepalive` 和自行传入的 `fetch`。
- `wechatTransport(url, options?)` 使用 `wx.request`，请传入小程序中已配置的 HTTPS 上报地址。默认以 `POST` 发送 JSON，支持 `headers`、`method`、`timeout`（毫秒）和自行传入的 `request`。
- `beaconTransport(url, options?)` 使用 `navigator.sendBeacon`。`sent` 表示浏览器已接收待发送数据。

`fetchTransport` 和 `wechatTransport` 收到非 2xx 响应时会抛出 `HttpTransportError`。可以通过它的 `status` 属性判断 HTTP 状态码。

自定义 transport 可直接传一个函数，参数是非空的记录数组。发送成功时返回 `void` 或已完成的 Promise，抛出错误或拒绝 Promise 会使整批上报返回 `failed`。

```ts
const reporter = createReporter({
  transport: (records) => {
    for (const record of records) console.info(record.name, record.data);
  },
});
```

### 并发限制与重试

`limitTransportConcurrency(transport, maxConcurrent?)` 限制同时执行的传输调用，并按入队顺序开始发送等待中的批次。默认每次发送一批。`retryTransport(transport, options?)` 默认最多尝试两次，间隔 500 毫秒。默认重试 HTTP 408、429、5xx 以及其他传输错误。可用 `maxAttempts`、`delayMs` 或 `shouldRetry(error, attempt)` 自定义策略。`attempt` 是本次失败的尝试次数，从 1 开始。

重试会复用原批次的记录和 ID。服务器可能已保存记录，但客户端仍收到传输错误，因此接收端可按上报 ID 去重。将并发限制放在重试包装的外层，可以让批次在重试期间保留发送名额。

```ts
import {
  createReporter,
  limitTransportConcurrency,
  retryTransport,
  wechatTransport,
} from '@dafengzhen/report';

const reporter = createReporter({
  batch: { intervalMs: 1000, maxSize: 20 },
  maxPending: 200,
  transport: limitTransportConcurrency(
    retryTransport(wechatTransport('https://example.com/reports', { timeout: 3500 }), {
      delayMs: 750,
    }),
  ),
});

function reportPageEnter(route: string, deviceId: Promise<string>) {
  return reporter.event('page.enter', {
    context: { route },
    resolveContext: async () => ({ deviceId: await deviceId }),
  });
}
```

## 许可证

[MIT](./LICENSE)
