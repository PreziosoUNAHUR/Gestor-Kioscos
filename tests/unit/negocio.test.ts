import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  applyCuadernoMovimiento,
  calculateCajaDifference,
  calculateCajaExpected,
  calculateCartTotal,
  calculateChange,
  calculateFiadoSummary,
  calculateSubtotal,
  clampDiscount,
  roundMoney,
} from '../../src/lib/business';
import { parseMoneyInput } from '../../src/lib/format';
import { generateIdempotencyKey } from '../../src/lib/idempotency';

describe('Cálculos de carrito y descuentos', () => {
  it('calcula subtotales con precisión decimal sin drift binario', () => {
    const subtotal = calculateSubtotal([
      { precioUnitario: 1250.1, cantidad: 3 },
      { precioUnitario: 0.2, cantidad: 1 },
    ]);
    assert.equal(subtotal, 3750.5);
  });

  it('ignora cantidades negativas o cero y trunca fracciones', () => {
    const subtotal = calculateSubtotal([
      { precioUnitario: 500, cantidad: 2.9 },
      { precioUnitario: 300, cantidad: -4 },
      { precioUnitario: 100, cantidad: 0 },
    ]);
    assert.equal(subtotal, 1000);
  });

  it('acota descuentos negativos a 0 y no permite superar el subtotal', () => {
    assert.equal(clampDiscount(-250, 1500), 0);
    assert.equal(clampDiscount(2000, 1500), 1500);
    assert.equal(clampDiscount(350.555, 1500), 350.56);
  });

  it('calcula el total final aplicando descuento acotado', () => {
    const items = [
      { precioUnitario: 1200, cantidad: 2 },
      { precioUnitario: 850.5, cantidad: 1 },
    ];
    assert.equal(calculateCartTotal(items, 0), 3250.5);
    assert.equal(calculateCartTotal(items, 250.5), 3000);
    assert.equal(calculateCartTotal(items, 99999), 0);
  });

  it('redondea correctamente casos borde y no finitos', () => {
    assert.equal(roundMoney(10.005), 10.01);
    assert.equal(roundMoney(Number.NaN), 0);
    assert.equal(roundMoney(Number.POSITIVE_INFINITY), 0);
  });
});

describe('Cálculo de vuelto en efectivo', () => {
  it('calcula vuelto exacto cuando el monto recibido cubre el total', () => {
    const res = calculateChange(5000, 3450.25);
    assert.deepEqual(res, {
      recibido: 5000,
      total: 3450.25,
      vuelto: 1549.75,
      faltante: 0,
      suficiente: true,
    });
  });

  it('indica vuelto 0 cuando el pago es exacto', () => {
    const res = calculateChange(2500, 2500);
    assert.equal(res.suficiente, true);
    assert.equal(res.vuelto, 0);
    assert.equal(res.faltante, 0);
  });

  it('calcula faltante cuando el monto recibido es insuficiente', () => {
    const res = calculateChange(1500, 2300.5);
    assert.equal(res.suficiente, false);
    assert.equal(res.vuelto, 0);
    assert.equal(res.faltante, 800.5);
  });
});

describe('Saldos de cuaderno (fiados)', () => {
  it('aplica cargos, pagos parciales, saldo a favor y ajustes', () => {
    let saldo = 0;
    saldo = applyCuadernoMovimiento(saldo, 'cargo', 2500);
    assert.equal(saldo, 2500);

    saldo = applyCuadernoMovimiento(saldo, 'cargo', 1250.5);
    assert.equal(saldo, 3750.5);

    saldo = applyCuadernoMovimiento(saldo, 'pago', 1750.5);
    assert.equal(saldo, 2000);

    // Pago mayor a la deuda deja saldo negativo (a favor del cliente)
    saldo = applyCuadernoMovimiento(saldo, 'pago', 2500);
    assert.equal(saldo, -500);

    // Ajuste fija el saldo explícitamente
    saldo = applyCuadernoMovimiento(saldo, 'ajuste', 0);
    assert.equal(saldo, 0);
  });

  it('resume deuda total pendiente, clientes con deuda y saldos a favor', () => {
    const summary = calculateFiadoSummary([1500.5, 0, -300, 4200.25, 0.004, -150.25]);
    assert.deepEqual(summary, {
      totalPendiente: 5700.75,
      clientesConDeuda: 2,
      totalAFavor: 450.25,
    });
  });
});

describe('Arqueo de caja y parseo de importes', () => {
  it('calcula efectivo esperado y diferencia (sobrante/faltante)', () => {
    const esperado = calculateCajaExpected({
      montoInicial: 10000,
      ventasEfectivo: 45200.5,
      gastosEfectivo: 3200,
      comprasEfectivo: 12000,
    });
    assert.equal(esperado, 40000.5);
    assert.equal(calculateCajaDifference(40500.5, esperado), 500);
    assert.equal(calculateCajaDifference(39800.5, esperado), -200);
    assert.equal(calculateCajaDifference(40000.5, esperado), 0);
  });

  it('parsea importes en formato es-AR y en-US', () => {
    assert.equal(parseMoneyInput('$ 1.234,50'), 1234.5);
    assert.equal(parseMoneyInput('1234.50'), 1234.5);
    assert.equal(parseMoneyInput(''), 0);
  });
});

describe('Claves de idempotencia', () => {
  it('genera UUID v4 válidos y únicos', () => {
    const uuidV4Regex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const keys = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const key = generateIdempotencyKey();
      assert.match(key, uuidV4Regex);
      keys.add(key);
    }
    assert.equal(keys.size, 50);
  });
});
