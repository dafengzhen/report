export interface AppInfo {
  name?: string;
  version?: string;
}

export interface BatchOptions {
  /** Time from the first report entering the batch. Defaults to 1,000 milliseconds. */
  intervalMs?: number;
  /** Maximum reports per batch. Defaults to 10. */
  maxSize?: number;
}

export type Context = Readonly<Record<string, unknown>>;

export type LogLevel = 'debug' | 'error' | 'fatal' | 'info' | 'warn';

export interface NormalizedError {
  cause?: unknown;
  message: string;
  name: string;
  stack?: string;
}

export type Processor = (
  record: ReportRecord,
) => null | Promise<null | ReportRecord> | ReportRecord;

export interface Reporter extends ReportScope {
  /** Stops accepting reports and drains pending work. */
  close(): Promise<void>;
  /** Sends and waits for reports pending at the time of the call. */
  flush(): Promise<void>;
  setEnabled(enabled: boolean): void;
}

export interface ReporterOptions extends ScopeOptions {
  app?: Readonly<AppInfo>;
  batch?: BatchOptions;
  enabled?: boolean;
  environment?: string;
  /** Maximum unfinished submissions across all scopes, including work in delivery. */
  maxPending?: number;
  /** Observes the outcome of each submission without blocking delivery or flushing. */
  onResult?: (result: ReportResult) => Promise<void> | void;
  /** Runs in order. Returning null filters the report. */
  processors?: readonly Processor[];
  transport: Transport;
}

export interface ReportErrorOptions extends ReportOptions {
  level?: 'error' | 'fatal';
  name?: string;
}

export type ReportInput =
  | ({ error: unknown; type: 'error' } & ReportErrorOptions)
  | ({ level: LogLevel; message: string; type: 'log' } & ReportLogOptions)
  | ({ name: string; type: 'custom' } & ReportOptions)
  | ({ name: string; type: 'event' } & ReportOptions);

export interface ReportLogOptions extends ReportOptions {
  name?: string;
}

export interface ReportOptions extends ScopeOptions {
  data?: unknown;
  /** Resolves additional context during preparation, overriding matching context keys. */
  resolveContext?: () => Context | Promise<Context>;
}

export type ReportRecord = Readonly<
  (
    | { error: NormalizedError; level: 'error' | 'fatal'; type: 'error' }
    | { level: LogLevel; message: string; type: 'log' }
    | { type: 'custom' }
    | { type: 'event' }
  ) &
    ReportMetadata
>;

export type ReportResult =
  | { error: Error; id: string; status: 'failed' }
  | { id: string; reason: 'filtered'; status: 'skipped' }
  | { id: string; status: 'sent' }
  | { id?: never; reason: 'capacity' | 'closed' | 'disabled'; status: 'skipped' };

export interface ReportScope {
  child(options: ScopeOptions): ReportScope;
  error(error: unknown, options?: ReportErrorOptions): Promise<ReportResult>;
  event(name: string, options?: ReportOptions): Promise<ReportResult>;
  log(level: LogLevel, message: string, options?: ReportLogOptions): Promise<ReportResult>;
  send(input: ReportInput): Promise<ReportResult>;
}

export interface ScopeOptions {
  context?: Context;
  tags?: readonly string[];
}

/** Delivers a non-empty array. Throw or reject to fail all reports in the batch. */
export type Transport = (records: readonly ReportRecord[]) => Promise<void> | void;

interface ReportMetadata extends ScopeOptions {
  app?: Readonly<AppInfo>;
  data?: unknown;
  environment?: string;
  id: string;
  name: string;
  timestamp: number;
}
