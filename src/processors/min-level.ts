import type { LogLevel, Processor } from '../core/types.js';

const priorities: Record<LogLevel, number> = {
  debug: 0,
  error: 3,
  fatal: 4,
  info: 1,
  warn: 2,
};

/** Keeps logs at or above the minimum level. */
export function minLevel(level: LogLevel): Processor {
  const minimum = priorities[level];
  if (typeof minimum !== 'number') {
    throw new RangeError('Minimum log level must be debug, info, warn, error, or fatal.');
  }

  return (record) => (record.type === 'log' && priorities[record.level] < minimum ? null : record);
}
