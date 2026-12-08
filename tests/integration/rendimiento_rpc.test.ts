import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { after, before, describe, it } from 'node:test';

import type { MetodoPago } from '../../src/lib/database.types';
import {
  cleanupTestResources,
  createAdminClient,
  createTestUser,
  type TestUser,
  type TypedClient,
} from './helpers/supabase';

const TOTAL_SALES = 5_000;
const TARGET_MS = 300;
const METODOS: MetodoPago[] = ['efectivo', 'debito', 'credito', 'transferencia', 'qr'];

describe('Benchmark RPC: estadisticas_negocio con 5.000 ventas', () => {
  let admin: TypedClient;
  let owner: TestUser;
  let kioscoId: string;
  const createdKioscos: string[] = [];
  const createdUsers: string[] = [];

  before(async () => {
    admin = createAdminClient();
    owner = await createTestUser(admin, 'bench-owner');
    createdUsers.push(owner.id);

    const { data: kiosco, error: kErr } = await owner.client.rpc('crear_kiosco', {
      p_nombre: 'Kiosco Benchmark 5K',
    });
    assert.ifError(kErr);
    assert.ok(kiosco);
    kioscoId = kiosco.id;
    createdKioscos.push(kioscoId);

    const { data: caja, error: cErr } = await owner.client.rpc('abrir_caja', {
      p_kiosco_id: kioscoId,
      p_monto_inicial: 10000,
    });
    assert.ifError(cErr);
    assert.ok(caja);

    const categorias = ['Bebidas', 'Golosinas', 'Snacks', 'Cigarrillos', 'Almacén'];
    const productSeed = Array.from({ length: 30 }, (_, i) => ({
      kiosco_id: kioscoId,
      codigo_barras: `779900000${String(i + 1).padStart(4, '0')}`,
      nombre: `Producto Bench ${i + 1}`,
      categoria: categorias[i % categorias.length]!,
      precio_costo: 400 + i * 25,
      precio_venta: 800 + i * 50,
      stock: 500,
      stock_minimo: 10,
    }));

    const { data: productos, error: pErr } = await admin
      .from('productos')
      .insert(productSeed)
      .select('id, nombre, codigo_barras, precio_venta, precio_costo');
    assert.ifError(pErr);
    assert.ok(productos && productos.length === 30);

    // Seed 5.000 ventas distribuidas en los últimos 60 días (~10.000 venta_items)
    const nowMs = Date.now();
    const spanMs = 60 * 24 * 60 * 60 * 1000;
    const BATCH = 500;

    for (let offset = 0; offset < TOTAL_SALES; offset += BATCH) {
      const ventasBatch = [];
      const itemsBatch = [];

      for (let i = 0; i < BATCH; i += 1) {
        const idx = offset + i;
        const ventaId = crypto.randomUUID();
        const fecha = new Date(nowMs - Math.floor(((idx + 1) / TOTAL_SALES) * spanMs)).toISOString();
        const p1 = productos[idx % productos.length]!;
        const p2 = productos[(idx * 7 + 3) % productos.length]!;
        const q1 = (idx % 3) + 1;
        const q2 = idx % 2 === 0 ? 1 : 0;

        const sub1 = Number(p1.precio_venta) * q1;
        const sub2 = q2 > 0 && p2.id !== p1.id ? Number(p2.precio_venta) * q2 : 0;
        const subtotal = sub1 + sub2;
        const descuento = idx % 10 === 0 ? 100 : 0;
        const total = subtotal - descuento;

        ventasBatch.push({
          id: ventaId,
          kiosco_id: kioscoId,
          caja_id: caja.id,
          numero: idx + 1,
          fecha,
          subtotal,
          descuento,
          total,
          metodo_pago: METODOS[idx % METODOS.length]!,
          estado: idx % 50 === 0 ? ('anulada' as const) : ('completada' as const),
          usuario_id: owner.id,
        });

        itemsBatch.push({
          venta_id: ventaId,
          kiosco_id: kioscoId,
          producto_id: p1.id,
          nombre: p1.nombre,
          codigo_barras: p1.codigo_barras,
          cantidad: q1,
          precio_unitario: Number(p1.precio_venta),
          costo_unitario: Number(p1.precio_costo),
        });

        if (q2 > 0 && p2.id !== p1.id) {
          itemsBatch.push({
            venta_id: ventaId,
            kiosco_id: kioscoId,
            producto_id: p2.id,
            nombre: p2.nombre,
            codigo_barras: p2.codigo_barras,
            cantidad: q2,
            precio_unitario: Number(p2.precio_venta),
            costo_unitario: Number(p2.precio_costo),
          });
        }
      }

      const { error: vErr } = await admin.from('ventas').insert(ventasBatch);
      assert.ifError(vErr);
      const { error: iErr } = await admin.from('venta_items').insert(itemsBatch);
      assert.ifError(iErr);
    }

    await admin
      .from('kiosco_secuencias')
      .upsert({ kiosco_id: kioscoId, ultimo_ticket: TOTAL_SALES });
  });

  after(async () => {
    await cleanupTestResources(admin, { kioscoIds: createdKioscos, userIds: createdUsers });
  });

  it(`ejecuta estadisticas_negocio (ventana de 30 días sobre 5.000 ventas) en < ${TARGET_MS}ms`, async () => {
    const hasta = new Date();
    const desde = new Date(hasta.getTime() - 30 * 24 * 60 * 60 * 1000);
    const compHasta = desde;
    const compDesde = new Date(desde.getTime() - 30 * 24 * 60 * 60 * 1000);

    // Warmup para que el planificador y buffers compartidos reflejen operación normal
    const warmup = await owner.client.rpc('estadisticas_negocio', {
      p_kiosco_id: kioscoId,
      p_desde: desde.toISOString(),
      p_hasta: hasta.toISOString(),
      p_comp_desde: compDesde.toISOString(),
      p_comp_hasta: compHasta.toISOString(),
      p_dias_stock: 30,
    });
    assert.ifError(warmup.error);
    assert.ok(warmup.data);

    const timings: number[] = [];
    let lastData: Record<string, unknown> | null = null;

    for (let run = 0; run < 5; run += 1) {
      const start = performance.now();
      const { data, error } = await owner.client.rpc('estadisticas_negocio', {
        p_kiosco_id: kioscoId,
        p_desde: desde.toISOString(),
        p_hasta: hasta.toISOString(),
        p_comp_desde: compDesde.toISOString(),
        p_comp_hasta: compHasta.toISOString(),
        p_dias_stock: 30,
      });
      const elapsed = performance.now() - start;
      assert.ifError(error);
      assert.ok(data && typeof data === 'object' && !Array.isArray(data));
      lastData = data as Record<string, unknown>;
      timings.push(elapsed);
    }

    const sorted = [...timings].sort((a, b) => a - b);
    const min = sorted[0]!;
    const median = sorted[Math.floor(sorted.length / 2)]!;
    const max = sorted[sorted.length - 1]!;
    const avg = timings.reduce((a, b) => a + b, 0) / timings.length;

    console.log(
      `[benchmark] estadisticas_negocio (5.000 ventas): min=${min.toFixed(1)}ms median=${median.toFixed(1)}ms avg=${avg.toFixed(1)}ms max=${max.toFixed(1)}ms`,
    );

    const actual = lastData!.actual as Record<string, number>;
    const ventasCount = actual.ventas ?? 0;
    assert.ok(ventasCount > 2000, `Esperaba >2000 ventas en la ventana, obtuvo ${ventasCount}`);
    assert.ok(
      median < TARGET_MS,
      `Mediana ${median.toFixed(1)}ms superó el objetivo de ${TARGET_MS}ms (tiempos: ${timings.map((t) => t.toFixed(1)).join(', ')}ms)`,
    );
  });
});
