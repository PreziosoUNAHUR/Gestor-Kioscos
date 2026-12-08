import { generateIdempotencyKey } from './idempotency';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogEntry = {
  timestamp: string;
  level: LogLevel;
  service: string;
  operation: string;
  correlationId: string;
  durationMs?: number;
  context?: Record<string, unknown>;
  error?: {
    code?: string;
    name?: string;
    message: string;
  };
};

export type LogSink = (level: LogLevel, serialized: string, entry: LogEntry) => void;

const SERVICE_NAME = 'gestor-kioscos';

const REDACTED_KEYS = new Set([
  'password',
  'token',
  'access_token',
  'refresh_token',
  'authorization',
  'apikey',
  'secret',
  'service_role_key',
]);

function sanitizeContext(
  context?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!context) return undefined;
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      clean[key] = '[REDACTED]';
    } else if (value !== undefined) {
      clean[key] = value;
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

function serializeError(error: unknown): LogEntry['error'] | undefined {
  if (!error) return undefined;
  if (error instanceof Error) {
    const code =
      'code' in error && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : undefined;
    return { name: error.name, code, message: error.message };
  }
  if (typeof error === 'object') {
    const record = error as Record<string, unknown>;
    return {
      code: typeof record.code === 'string' ? record.code : undefined,
      message: typeof record.message === 'string' ? record.message : 'Unknown error',
    };
  }
  return { message: String(error) };
}

function defaultSink(level: LogLevel, serialized: string): void {
  if (level === 'error') {
    console.error(serialized);
  } else if (level === 'warn') {
    console.warn(serialized);
  } else if (level === 'debug') {
    console.debug(serialized);
  } else {
    console.info(serialized);
  }
}

let activeSink: LogSink = defaultSink;

export function setLogSink(sink: LogSink | null): void {
  activeSink = sink ?? defaultSink;
}

export function createCorrelationId(): string {
  return generateIdempotencyKey();
}

function emit(
  level: LogLevel,
  operation: string,
  options?: {
    correlationId?: string;
    durationMs?: number;
    context?: Record<string, unknown>;
    error?: unknown;
  },
): LogEntry {
  const entry: LogEntry = {
    timestamp: new Date().toISOString(),
    level,
    service: SERVICE_NAME,
    operation,
    correlationId: options?.correlationId ?? createCorrelationId(),
    ...(options?.durationMs !== undefined
      ? { durationMs: Math.round(options.durationMs * 100) / 100 }
      : {}),
    ...(options?.context ? { context: sanitizeContext(options.context) } : {}),
    ...(options?.error !== undefined ? { error: serializeError(options.error) } : {}),
  };

  activeSink(level, JSON.stringify(entry), entry);
  return entry;
}

export const logger = {
  debug: (
    operation: string,
    options?: { correlationId?: string; durationMs?: number; context?: Record<string, unknown> },
  ) => emit('debug', operation, options),

  info: (
    operation: string,
    options?: { correlationId?: string; durationMs?: number; context?: Record<string, unknown> },
  ) => emit('info', operation, options),

  warn: (
    operation: string,
    options?: {
      correlationId?: string;
      durationMs?: number;
      context?: Record<string, unknown>;
      error?: unknown;
    },
  ) => emit('warn', operation, options),

  error: (
    operation: string,
    options?: {
      correlationId?: string;
      durationMs?: number;
      context?: Record<string, unknown>;
      error?: unknown;
    },
  ) => emit('error', operation, options),

  /**
   * Mide la duración de una operación asíncrona y registra inicio/fin en JSON
   * estructurado con un correlationId compartido.
   */
  async measure<T>(
    operation: string,
    fn: (correlationId: string) => Promise<T>,
    options?: { correlationId?: string; context?: Record<string, unknown> },
  ): Promise<T> {
    const correlationId = options?.correlationId ?? createCorrelationId();
    const start = Date.now();
    try {
      const result = await fn(correlationId);
      emit('info', operation, {
        correlationId,
        durationMs: Date.now() - start,
        context: { status: 'ok', ...options?.context },
      });
      return result;
    } catch (error) {
      emit('error', operation, {
        correlationId,
        durationMs: Date.now() - start,
        context: { status: 'error', ...options?.context },
        error,
      });
      throw error;
    }
  },
};
