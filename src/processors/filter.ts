import type { Processor, ReportRecord } from '../core/types.js';

/** Keeps reports for which the predicate returns true. */
export function filter(
  shouldSend: (record: ReportRecord) => boolean | Promise<boolean>,
): Processor {
  return async (record) => ((await shouldSend(record)) ? record : null);
}
