import type { CajaRow, MetodoPago, ProductoRow, VentaRow } from '@/lib/database.types';
import { generateIdempotencyKey } from '@/lib/idempotency';
import { supabase } from '@/lib/supabase';

export type RegistrarVentaItemInput = {
  producto_id: string;
  cantidad: number;
};

export type RegistrarVentaInput = {
  kioscoId: string;
  items: RegistrarVentaItemInput[];
  metodoPago: MetodoPago;
  descuento?: number;
  montoRecibido?: number | null;
  notas?: string | null;
  clienteId?: string | null;
  idempotencyKey?: string;
};

export type AjustarStockInput = {
  productoId: string;
  stockNuevo?: number;
  delta?: number;
  motivo?: string | null;
  idempotencyKey?: string;
};

export type CerrarCajaInput = {
  cajaId: string;
  efectivoContado: number;
  notas?: string | null;
  idempotencyKey?: string;
};

export type AnularVentaInput = {
  ventaId: string;
  motivo: string;
  idempotencyKey?: string;
};

export async function registrarVentaRpc(input: RegistrarVentaInput): Promise<{
  data: VentaRow | null;
  error: unknown;
  idempotencyKey: string;
}> {
  const idempotencyKey = input.idempotencyKey ?? generateIdempotencyKey();
  const { data, error } = await supabase.rpc('registrar_venta', {
    p_kiosco_id: input.kioscoId,
    p_items: input.items,
    p_metodo_pago: input.metodoPago,
    p_descuento: input.descuento ?? 0,
    p_monto_recibido: input.montoRecibido ?? null,
    p_notas: input.notas?.trim() || null,
    p_cliente_id: input.clienteId ?? null,
    p_idempotency_key: idempotencyKey,
  });

  return { data: data ?? null, error, idempotencyKey };
}

export async function ajustarStockRpc(input: AjustarStockInput): Promise<{
  data: ProductoRow | null;
  error: unknown;
  idempotencyKey: string;
}> {
  const idempotencyKey = input.idempotencyKey ?? generateIdempotencyKey();
  const { data, error } = await supabase.rpc('ajustar_stock', {
    p_producto_id: input.productoId,
    p_stock_nuevo: input.stockNuevo ?? null,
    p_motivo: input.motivo?.trim() || null,
    p_idempotency_key: idempotencyKey,
    p_delta: input.delta ?? null,
  });

  return { data: data ?? null, error, idempotencyKey };
}

export async function cerrarCajaRpc(input: CerrarCajaInput): Promise<{
  data: CajaRow | null;
  error: unknown;
  idempotencyKey: string;
}> {
  const idempotencyKey = input.idempotencyKey ?? generateIdempotencyKey();
  const { data, error } = await supabase.rpc('cerrar_caja', {
    p_caja_id: input.cajaId,
    p_efectivo_contado: Math.max(0, input.efectivoContado),
    p_notas: input.notas?.trim() || null,
    p_idempotency_key: idempotencyKey,
  });

  return { data: data ?? null, error, idempotencyKey };
}

export async function anularVentaRpc(input: AnularVentaInput): Promise<{
  data: VentaRow | null;
  error: unknown;
  idempotencyKey: string;
}> {
  const idempotencyKey = input.idempotencyKey ?? generateIdempotencyKey();
  const { data, error } = await supabase.rpc('anular_venta', {
    p_venta_id: input.ventaId,
    p_motivo: input.motivo.trim(),
    p_idempotency_key: idempotencyKey,
  });

  return { data: data ?? null, error, idempotencyKey };
}
