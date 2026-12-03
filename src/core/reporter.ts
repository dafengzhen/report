import type {
  Reporter,
  ReporterOptions,
  ReportInput,
  ReportRecord,
  ReportResult,
  ReportScope,
  ScopeOptions,
} from './types.js';

import { createDelivery } from './delivery.js';
import { normalizeError, toError } from './normalize-error.js';

interface PendingReport {
  id: string;
  ready: Promise<unknown>;
  result: Promise<ReportResult>;
}

export function createReporter(options: ReporterOptions): Reporter {
  const { app, batch, environment, maxPending, onResult, transport } = options;
  if (typeof transport !== 'function') {
    throw new TypeError('createReporter requires a transport function.');
  }
  if (maxPending !== undefined && (!Number.isSafeInteger(maxPending) || maxPending < 1)) {
    throw new RangeError('maxPending must be a positive safe integer.');
  }

  const delivery = createDelivery(transport, batch);
  const processors = [...(options.processors ?? [])];
  const metadata = {
    ...(app === undefined ? {} : { app: { ...app } }),
    ...(environment === undefined ? {} : { environment }),
  };
  const pending = new Set<PendingReport>();
  let enabled = options.enabled ?? true;
  let closing: Promise<void> | undefined;

  function observe(result: ReportResult): ReportResult {
    if (onResult) {
      void Promise.resolve()
        .then(() => onResult(result))
        .catch(() => {});
    }
    return result;
  }

  function submit(input: ReportInput, scope: ScopeOptions): Promise<ReportResult> {
    if (closing || !enabled) {
      return Promise.resolve(
        observe({ reason: closing ? 'closed' : 'disabled', status: 'skipped' }),
      );
    }
    if (maxPending !== undefined && pending.size >= maxPending) {
      return Promise.resolve(observe({ reason: 'capacity', status: 'skipped' }));
    }

    const timestamp = Date.now();
    const id = `r_${timestamp.toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    const report = { ...input, ...mergeScope(scope, input) };
    const ready = Promise.resolve().then(async () => {
      let outgoing = createRecord(report, { ...metadata, id, timestamp });
      if (report.resolveContext) {
        outgoing = {
          ...outgoing,
          context: { ...outgoing.context, ...(await report.resolveContext()) },
        };
      }
      for (const process of processors) {
        const next = await process(outgoing);
        if (next === null) {
          return null;
        }
        outgoing = next;
      }
      // Flushing can dispatch the batch once this record has been queued.
      return { sent: delivery.send({ ...outgoing, id, timestamp }) };
    });
    const result = ready
      .then(async (prepared): Promise<ReportResult> => {
        if (prepared === null) {
          return { id, reason: 'filtered', status: 'skipped' };
        }
        await prepared.sent;
        return { id, status: 'sent' };
      })
      .catch((error: unknown): ReportResult => ({ error: toError(error), id, status: 'failed' }));
    const entry = { id, ready, result };
    pending.add(entry);
    return result.then((outcome) => {
      pending.delete(entry);
      return observe(outcome);
    });
  }

  async function flush(): Promise<void> {
    const snapshot = [...pending];
    if (snapshot.length === 0) {
      return;
    }
    const ids = new Set(snapshot.map(({ id }) => id));
    delivery.flush(ids);
    await Promise.allSettled(snapshot.map(({ ready }) => ready));
    delivery.flush(ids);
    const outcomes = await Promise.all(snapshot.map(({ result }) => result));
    const failed = outcomes.find((outcome) => outcome.status === 'failed');
    if (failed) {
      throw failed.error;
    }
  }

  function createScope(scope: ScopeOptions): ReportScope {
    return {
      child: (options) => createScope(mergeScope(scope, options)),
      error: (error, options) => submit({ ...options, error, type: 'error' }, scope),
      event: (name, options) => submit({ ...options, name, type: 'event' }, scope),
      log: (level, message, options) => submit({ ...options, level, message, type: 'log' }, scope),
      send: (input) => submit(input, scope),
    };
  }

  return {
    ...createScope(mergeScope({}, options)),
    close: () => (closing ??= flush()),
    flush,
    setEnabled(value) {
      enabled = value;
    },
  };
}

function createRecord(
  input: ReportInput,
  metadata: Pick<ReportRecord, 'app' | 'environment' | 'id' | 'timestamp'>,
): ReportRecord {
  const name =
    input.type === 'log' || input.type === 'error' ? (input.name ?? input.type) : input.name;
  if (typeof name !== 'string' || name.trim() === '') {
    throw new TypeError('Report name must be a non-empty string.');
  }
  const details = {
    ...metadata,
    ...(metadata.app === undefined ? {} : { app: { ...metadata.app } }),
    ...(input.context === undefined ? {} : { context: input.context }),
    ...(input.data === undefined ? {} : { data: input.data }),
    name,
    ...(input.tags === undefined ? {} : { tags: input.tags }),
  };

  if (input.type === 'error') {
    return {
      ...details,
      error: normalizeError(input.error),
      level: input.level ?? 'error',
      type: 'error',
    };
  }
  if (input.type === 'log') {
    return { ...details, level: input.level, message: input.message, type: 'log' };
  }
  return { ...details, type: input.type };
}

function mergeScope(parent: ScopeOptions, local: ScopeOptions): ScopeOptions {
  return {
    ...(parent.context || local.context
      ? { context: { ...parent.context, ...local.context } }
      : {}),
    ...(parent.tags || local.tags
      ? { tags: [...new Set([...(parent.tags ?? []), ...(local.tags ?? [])])] }
      : {}),
  };
}
