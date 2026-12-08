import type { TipoMovCuaderno } from './database.types';

export type PricedItem = {
  precioUnitario: number;
  cantidad: number;
};

export type ChangeCalculation = {
  recibido: number;
  total: number;
  vuelto: number;
  faltante: number;
  suficiente: boolean;
};

export type FiadoSummary = {
  totalPendiente: number;
  clientesConDeuda: number;
  totalAFavor: number;
};

export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function calculateSubtotal(items: PricedItem[]): number {
  return roundMoney(
    items.reduce((acc, item) => {
      const qty = Math.max(0, Math.floor(item.cantidad));
      const price = Math.max(0, Number(item.precioUnitario) || 0);
      return acc + price * qty;
    }, 0),
  );
}

export function clampDiscount(descuento: number, subtotal: number): number {
  const safeSubtotal = Math.max(0, roundMoney(subtotal));
  const safeDiscount = Math.max(0, roundMoney(descuento));
  return Math.min(safeDiscount, safeSubtotal);
}

export function calculateCartTotal(items: PricedItem[], descuento: number): number {
  const subtotal = calculateSubtotal(items);
  const clamped = clampDiscount(descuento, subtotal);
  return Math.max(0, roundMoney(subtotal - clamped));
}

export function calculateChange(montoRecibido: number, total: number): ChangeCalculation {
  const safeTotal = Math.max(0, roundMoney(total));
  const safeRecibido = Math.max(0, roundMoney(montoRecibido));
  const diff = roundMoney(safeRecibido - safeTotal);

  return {
    recibido: safeRecibido,
    total: safeTotal,
    vuelto: diff >= 0 ? diff : 0,
    faltante: diff < 0 ? Math.abs(diff) : 0,
    suficiente: diff >= 0,
  };
}

export function applyCuadernoMovimiento(
  saldoActual: number,
  tipo: TipoMovCuaderno,
  monto: number,
): number {
  const safeSaldo = roundMoney(saldoActual);
  const safeMonto = Math.max(0, roundMoney(monto));

  if (tipo === 'cargo') return roundMoney(safeSaldo + safeMonto);
  if (tipo === 'pago') return roundMoney(safeSaldo - safeMonto);
  return safeMonto;
}

export function calculateFiadoSummary(saldos: number[]): FiadoSummary {
  let totalPendiente = 0;
  let clientesConDeuda = 0;
  let totalAFavor = 0;

  for (const raw of saldos) {
    const saldo = roundMoney(raw);
    if (saldo > 0.009) {
      totalPendiente = roundMoney(totalPendiente + saldo);
      clientesConDeuda += 1;
    } else if (saldo < -0.009) {
      totalAFavor = roundMoney(totalAFavor + Math.abs(saldo));
    }
  }

  return { totalPendiente, clientesConDeuda, totalAFavor };
}

export function calculateCajaExpected(input: {
  montoInicial: number;
  ventasEfectivo: number;
  gastosEfectivo: number;
  comprasEfectivo: number;
}): number {
  return roundMoney(
    input.montoInicial + input.ventasEfectivo - input.gastosEfectivo - input.comprasEfectivo,
  );
}

export function calculateCajaDifference(efectivoContado: number, efectivoEsperado: number): number {
  return roundMoney(efectivoContado - efectivoEsperado);
}
