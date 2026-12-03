import type { Transport } from '../core/types.js';

export function limitTransportConcurrency(transport: Transport, maxConcurrent = 1): Transport {
  if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new RangeError('maxConcurrent must be a positive safe integer.');
  }

  const waiting: (() => void)[] = [];
  let active = 0;

  return async (records) => {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      active++;
    }

    try {
      await transport(records);
    } finally {
      // Hand the slot directly to the oldest waiting call.
      const next = waiting.shift();
      if (next) {
        next();
      } else {
        active--;
      }
    }
  };
}
