import type { Logger } from "@nestjs/common";
import type { LogEntry, LogLevel } from "@temporalio/worker";

/**
 * Waits for `ms` milliseconds. Resolves early, without an error, as soon as
 * `signal` aborts, so a retry loop can stop waiting when the app shuts down.
 */
export const delay = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Logs with `fatal` when the installed NestJS version has it (10.2+). */
export function logFatal(logger: Logger, message: string, error: unknown) {
  const stack = error instanceof Error ? error.stack : undefined;
  if (typeof logger.fatal === "function") {
    logger.fatal(message, stack);
  } else {
    logger.error(message, stack);
  }
}

// NestJS and pino have levels that Temporal doesn't know
const LOG_LEVELS: Readonly<Record<string, LogLevel>> = {
  trace: "TRACE",
  verbose: "TRACE",
  debug: "DEBUG",
  log: "INFO",
  info: "INFO",
  warn: "WARN",
  error: "ERROR",
  fatal: "ERROR",
};

/** The Temporal level of an `app.logLevel`, `INFO` for one it doesn't know. */
export const toTemporalLogLevel = (level: unknown): LogLevel =>
  LOG_LEVELS[`${level}`.toLowerCase()] ?? "INFO";

const LOG_METHODS = {
  TRACE: "verbose",
  DEBUG: "debug",
  INFO: "log",
  WARN: "warn",
  ERROR: "error",
} as const satisfies Record<LogLevel, keyof Logger>;

/** Writes an entry of the Temporal SDK with the level it has. */
export function logTemporalEntry(logger: Logger, entry: LogEntry) {
  const { error } = entry.meta ?? {};
  logger[LOG_METHODS[entry.level]]({
    message: entry.message,
    timestamp: entry.timestampNanos,
    ...entry.meta,
    // An Error has no enumerable properties, so as JSON it would be empty
    ...(error instanceof Error ? { error: error.stack } : {}),
  });
}

/**
 * A promise settled once, from outside. A no-op handler is attached so a
 * rejection nobody waits for is not reported as unhandled.
 */
export class Deferred {
  readonly promise: Promise<void>;
  private settled = false;
  private resolveFn: () => void = () => undefined;
  private rejectFn: (reason: unknown) => void = () => undefined;

  constructor() {
    this.promise = new Promise<void>((resolve, reject) => {
      this.resolveFn = resolve;
      this.rejectFn = reject;
    });
    this.promise.catch(() => undefined);
  }

  resolve() {
    if (this.settled) return;
    this.settled = true;
    this.resolveFn();
  }

  reject(reason: unknown) {
    if (this.settled) return;
    this.settled = true;
    this.rejectFn(reason);
  }
}

export function resolveRetry(
  retry: { attempts?: number; delayMs?: number } | undefined,
  defaults: { attempts: number; delayMs: number },
) {
  const attempts = Math.max(
    1,
    Math.floor(retry?.attempts ?? defaults.attempts),
  );
  const delayMs = Math.max(0, retry?.delayMs ?? defaults.delayMs);
  return { attempts, delayMs };
}
