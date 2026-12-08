import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { getErrorMessage, isPermissionError, isUniqueViolation } from '../../src/lib/errors';
import { logger, setLogSink, type LogEntry } from '../../src/lib/logger';

describe('Mapeo seguro de errores (src/lib/errors.ts)', () => {
  it('mapea prefijos de dominio de RPCs a mensajes claros en español', () => {
    assert.match(
      getErrorMessage({ code: 'P0001', message: 'STOCK_INSUFICIENTE: Stock insuficiente para "Coca"' }),
      /Stock insuficiente/i,
    );
    assert.match(
      getErrorMessage({ code: 'P0001', message: 'TURNO_YA_CERRADO: La caja ya está cerrada' }),
      /turno de caja ya fue cerrado/i,
    );
    assert.match(
      getErrorMessage({ code: 'P0001', message: 'VENTA_YA_ANULADA: La venta ya está anulada' }),
      /anulada previamente/i,
    );
    assert.match(
      getErrorMessage({ code: '42501', message: 'PERMISO_DENEGADO: Sólo un owner o admin' }),
      /permisos suficientes/i,
    );
  });

  it('oculta detalles internos de PostgreSQL y políticas RLS', () => {
    const rlsError = {
      code: '42501',
      message: 'new row violates row-level security policy for table "productos"',
    };
    const msg = getErrorMessage(rlsError);
    assert.equal(msg.includes('productos'), false);
    assert.equal(msg.includes('row-level security'), false);
    assert.equal(isPermissionError(rlsError), true);

    const uniqueError = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "productos_barcode_uq"',
    };
    const uMsg = getErrorMessage(uniqueError);
    assert.equal(uMsg.includes('productos_barcode_uq'), false);
    assert.equal(isUniqueViolation(uniqueError), true);

    const rawSchemaLeak = new Error('permission denied for table public.ventas');
    const leakMsg = getErrorMessage(rawSchemaLeak);
    assert.equal(leakMsg.includes('public.ventas'), false);
  });
});

describe('Logging estructurado JSON (src/lib/logger.ts)', () => {
  afterEach(() => {
    setLogSink(null);
  });

  it('emite JSON válido con correlationId, timestamp, service y sanitiza secretos', () => {
    const captured: { raw: string; entry: LogEntry }[] = [];
    setLogSink((_level, raw, entry) => {
      captured.push({ raw, entry });
    });

    logger.info('venta.checkout', {
      context: { kioscoId: 'k-1', password: 'secret-value', access_token: 'jwt-123' },
    });

    assert.equal(captured.length, 1);
    const parsed = JSON.parse(captured[0]!.raw) as LogEntry;
    assert.equal(parsed.service, 'gestor-kioscos');
    assert.equal(parsed.operation, 'venta.checkout');
    assert.ok(parsed.correlationId.length >= 32);
    assert.equal(parsed.context?.kioscoId, 'k-1');
    assert.equal(parsed.context?.password, '[REDACTED]');
    assert.equal(parsed.context?.access_token, '[REDACTED]');
  });

  it('mide duración en logger.measure tanto en éxito como en error', async () => {
    const entries: LogEntry[] = [];
    setLogSink((_level, _raw, entry) => entries.push(entry));

    const value = await logger.measure('op.ok', async () => 42);
    assert.equal(value, 42);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.level, 'info');
    assert.equal(typeof entries[0]?.durationMs, 'number');

    await assert.rejects(
      () =>
        logger.measure('op.fail', async () => {
          throw new Error('fallo simulado');
        }),
      /fallo simulado/,
    );
    assert.equal(entries.length, 2);
    assert.equal(entries[1]?.level, 'error');
    assert.equal(entries[1]?.error?.message, 'fallo simulado');
  });
});
