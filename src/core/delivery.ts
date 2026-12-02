import type { BatchOptions, ReportRecord, Transport } from './types.js';

interface Delivery {
  flush(ids: ReadonlySet<string>): void;
  send(record: ReportRecord): Promise<void>;
}

interface QueuedReport {
  record: ReportRecord;
  reject: (reason: unknown) => void;
  resolve: () => void;
}

export function createDelivery(transport: Transport, batch?: BatchOptions): Delivery {
  if (!batch) {
    return {
      flush() {},
      async send(record) {
        await transport([record]);
      },
    };
  }

  const { intervalMs = 1000, maxSize = 10 } = batch;
  if (!Number.isSafeInteger(maxSize) || maxSize < 1) {
    throw new RangeError('batch.maxSize must be a positive safe integer.');
  }
  if (!Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > 2_147_483_647) {
    throw new RangeError('batch.intervalMs must be an integer from 1 to 2147483647.');
  }

  const queue: QueuedReport[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  function dispatch(): void {
    if (queue.length === 0) {
      return;
    }

    clearTimeout(timer);
    timer = undefined;
    const entries = queue.splice(0);
    void Promise.resolve()
      .then(() => transport(entries.map(({ record }) => record)))
      .then(
        () => {
          for (const entry of entries) {
            entry.resolve();
          }
        },
        (error: unknown) => {
          for (const entry of entries) {
            entry.reject(error);
          }
        },
      );
  }

  return {
    flush(ids) {
      if (queue.some(({ record }) => ids.has(record.id))) {
        dispatch();
      }
    },
    send(record) {
      return new Promise<void>((resolve, reject) => {
        queue.push({ record, reject, resolve });
        if (queue.length === maxSize) {
          dispatch();
        } else {
          timer ??= setTimeout(dispatch, intervalMs);
        }
      });
    },
  };
}
