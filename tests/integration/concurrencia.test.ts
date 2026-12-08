import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import {
  addKioscoMember,
  cleanupTestResources,
  createAdminClient,
  createTestUser,
  type TestUser,
  type TypedClient,
} from './helpers/supabase';

describe('Integración PostgreSQL: Concurrencia, Idempotencia y Anulación', () => {
  let admin: TypedClient;
  let owner: TestUser;
  let cajero1: TestUser;
  let cajero2: TestUser;
  const createdKioscos: string[] = [];
  const createdUsers: string[] = [];

  before(async () => {
    admin = createAdminClient();
    owner = await createTestUser(admin, 'conc-owner');
    cajero1 = await createTestUser(admin, 'conc-cajero1');
    cajero2 = await createTestUser(admin, 'conc-cajero2');
    createdUsers.push(owner.id, cajero1.id, cajero2.id);
  });

  after(async () => {
    await cleanupTestResources(admin, { kioscoIds: createdKioscos, userIds: createdUsers });
  });

  async function createFreshKiosco(nombre: string) {
    const { data: kiosco, error: kErr } = await owner.client.rpc('crear_kiosco', {
      p_nombre: nombre,
    });
    assert.ifError(kErr);
    assert.ok(kiosco);
    createdKioscos.push(kiosco.id);

    await addKioscoMember(admin, kiosco.id, cajero1.id, 'cajero');
    await addKioscoMember(admin, kiosco.id, cajero2.id, 'cajero');

    const { data: caja, error: cErr } = await owner.client.rpc('abrir_caja', {
      p_kiosco_id: kiosco.id,
      p_monto_inicial: 5000,
    });
    assert.ifError(cErr);
    assert.ok(caja);

    return { kiosco, caja };
  }

  it('impide overselling cuando dos cajeros compran simultáneamente la última unidad de stock', async () => {
    const { kiosco } = await createFreshKiosco('Kiosco Last Unit');

    const { data: prod, error: pErr } = await owner.client
      .from('productos')
      .insert({
        kiosco_id: kiosco.id,
        nombre: 'Alfajor Último',
        precio_costo: 400,
        precio_venta: 1000,
        stock: 1,
      })
      .select('*')
      .single();
    assert.ifError(pErr);
    assert.ok(prod);

    const [res1, res2] = await Promise.all([
      cajero1.client.rpc('registrar_venta', {
        p_kiosco_id: kiosco.id,
        p_items: [{ producto_id: prod.id, cantidad: 1 }],
        p_metodo_pago: 'efectivo',
        p_idempotency_key: crypto.randomUUID(),
      }),
      cajero2.client.rpc('registrar_venta', {
        p_kiosco_id: kiosco.id,
        p_items: [{ producto_id: prod.id, cantidad: 1 }],
        p_metodo_pago: 'efectivo',
        p_idempotency_key: crypto.randomUUID(),
      }),
    ]);

    const successes = [res1, res2].filter((r) => !r.error && r.data);
    const failures = [res1, res2].filter((r) => Boolean(r.error));

    assert.equal(successes.length, 1, 'Exactamente una venta debe aprobarse');
    assert.equal(failures.length, 1, 'Exactamente una venta debe fallar por stock insuficiente');
    assert.match(failures[0]!.error!.message, /STOCK_INSUFICIENTE/i);

    const { data: updatedProd } = await admin
      .from('productos')
      .select('stock')
      .eq('id', prod.id)
      .single();
    assert.equal(updatedProd?.stock, 0, 'El stock final debe ser exactamente 0');
  });

  it('impide doble cierre cuando dos cajeros cierran simultáneamente la misma caja', async () => {
    const { caja } = await createFreshKiosco('Kiosco Double Close');

    const [close1, close2] = await Promise.all([
      cajero1.client.rpc('cerrar_caja', {
        p_caja_id: caja.id,
        p_efectivo_contado: 5000,
        p_notas: 'Cierre 1',
        p_idempotency_key: crypto.randomUUID(),
      }),
      cajero2.client.rpc('cerrar_caja', {
        p_caja_id: caja.id,
        p_efectivo_contado: 5000,
        p_notas: 'Cierre 2',
        p_idempotency_key: crypto.randomUUID(),
      }),
    ]);

    const successes = [close1, close2].filter((r) => !r.error && r.data);
    const failures = [close1, close2].filter((r) => Boolean(r.error));

    assert.equal(successes.length, 1, 'Sólo un cierre de caja debe completarse');
    assert.equal(failures.length, 1, 'El segundo cierre concurrente debe rechazarse');
    assert.match(failures[0]!.error!.message, /TURNO_YA_CERRADO/i);

    const { data: dbCaja } = await admin.from('cajas').select('estado').eq('id', caja.id).single();
    assert.equal(dbCaja?.estado, 'cerrada');
  });

  it('asigna números de ticket estrictamente únicos y secuenciales bajo ventas concurrentes', async () => {
    const { kiosco } = await createFreshKiosco('Kiosco Secuencia');

    const { data: prod, error: pErr } = await owner.client
      .from('productos')
      .insert({
        kiosco_id: kiosco.id,
        nombre: 'Agua Mineral 500ml',
        precio_costo: 300,
        precio_venta: 800,
        stock: 50,
      })
      .select('*')
      .single();
    assert.ifError(pErr);
    assert.ok(prod);

    const TOTAL_SALES = 10;
    const calls = Array.from({ length: TOTAL_SALES }, (_, i) => {
      const actor = i % 2 === 0 ? cajero1 : cajero2;
      return actor.client.rpc('registrar_venta', {
        p_kiosco_id: kiosco.id,
        p_items: [{ producto_id: prod.id, cantidad: 1 }],
        p_metodo_pago: 'efectivo',
        p_idempotency_key: crypto.randomUUID(),
      });
    });

    const results = await Promise.all(calls);
    for (const r of results) {
      assert.ifError(r.error);
      assert.ok(r.data);
    }

    const tickets = results.map((r) => Number(r.data!.numero)).sort((a, b) => a - b);
    assert.deepEqual(
      tickets,
      Array.from({ length: TOTAL_SALES }, (_, i) => i + 1),
      'Los números de ticket deben ser 1..10 sin duplicados ni saltos',
    );

    const { data: finalProd } = await admin
      .from('productos')
      .select('stock')
      .eq('id', prod.id)
      .single();
    assert.equal(finalProd?.stock, 50 - TOTAL_SALES);
  });

  it('es idempotente al reintentar la misma venta (concurrente y secuencial) con la misma idempotency_key', async () => {
    const { kiosco } = await createFreshKiosco('Kiosco Idempotencia');

    const { data: prod, error: pErr } = await owner.client
      .from('productos')
      .insert({
        kiosco_id: kiosco.id,
        nombre: 'Gaseosa Cola 500ml',
        precio_costo: 600,
        precio_venta: 1500,
        stock: 10,
      })
      .select('*')
      .single();
    assert.ifError(pErr);
    assert.ok(prod);

    const idemKey = crypto.randomUUID();

    // Dos reintentos concurrentes + un reintento posterior con la misma clave
    const [r1, r2] = await Promise.all([
      cajero1.client.rpc('registrar_venta', {
        p_kiosco_id: kiosco.id,
        p_items: [{ producto_id: prod.id, cantidad: 2, precio_unitario: 1 }], // precio cliente debe ignorarse
        p_metodo_pago: 'efectivo',
        p_idempotency_key: idemKey,
      }),
      cajero1.client.rpc('registrar_venta', {
        p_kiosco_id: kiosco.id,
        p_items: [{ producto_id: prod.id, cantidad: 2, precio_unitario: 1 }],
        p_metodo_pago: 'efectivo',
        p_idempotency_key: idemKey,
      }),
    ]);

    const r3 = await cajero1.client.rpc('registrar_venta', {
      p_kiosco_id: kiosco.id,
      p_items: [{ producto_id: prod.id, cantidad: 2 }],
      p_metodo_pago: 'efectivo',
      p_idempotency_key: idemKey,
    });

    assert.ifError(r1.error);
    assert.ifError(r2.error);
    assert.ifError(r3.error);
    assert.ok(r1.data && r2.data && r3.data);

    assert.equal(r1.data.id, r2.data.id);
    assert.equal(r1.data.id, r3.data.id);
    assert.equal(r1.data.numero, r3.data.numero);
    // Verifica cálculo de precio estrictamente server-side (2 * 1500 = 3000, nunca 2 * 1)
    assert.equal(Number(r1.data.total), 3000);

    const { data: finalProd } = await admin
      .from('productos')
      .select('stock')
      .eq('id', prod.id)
      .single();
    assert.equal(finalProd?.stock, 8, 'El stock debe descontarse una sola vez (10 - 2 = 8)');

    const { count: ventasCount } = await admin
      .from('ventas')
      .select('*', { count: 'exact', head: true })
      .eq('kiosco_id', kiosco.id);
    assert.equal(ventasCount, 1);
  });

  it('anula una venta fiada restaurando exactamente stock, kardex y saldo del cuaderno', async () => {
    const { kiosco } = await createFreshKiosco('Kiosco Anulación');

    const { data: prod, error: pErr } = await owner.client
      .from('productos')
      .insert({
        kiosco_id: kiosco.id,
        nombre: 'Yerba Mate 500g',
        precio_costo: 1400,
        precio_venta: 2500,
        stock: 6,
      })
      .select('*')
      .single();
    assert.ifError(pErr);
    assert.ok(prod);

    const { data: cliente, error: clErr } = await owner.client
      .from('cuaderno_contactos')
      .insert({
        kiosco_id: kiosco.id,
        tipo: 'cliente',
        nombre: 'Carlos Vecino',
      })
      .select('*')
      .single();
    assert.ifError(clErr);
    assert.ok(cliente);

    const { data: venta, error: vErr } = await cajero1.client.rpc('registrar_venta', {
      p_kiosco_id: kiosco.id,
      p_items: [{ producto_id: prod.id, cantidad: 2 }],
      p_metodo_pago: 'otro',
      p_cliente_id: cliente.id,
      p_idempotency_key: crypto.randomUUID(),
    });
    assert.ifError(vErr);
    assert.ok(venta);
    assert.equal(Number(venta.total), 5000);

    // Confirmar impacto previo a anulación
    const { data: prodBefore } = await admin.from('productos').select('stock').eq('id', prod.id).single();
    const { data: cliBefore } = await admin
      .from('cuaderno_contactos')
      .select('saldo_fiado')
      .eq('id', cliente.id)
      .single();
    assert.equal(prodBefore?.stock, 4);
    assert.equal(Number(cliBefore?.saldo_fiado), 5000);

    // Anular venta como owner
    const { data: anulada, error: aErr } = await owner.client.rpc('anular_venta', {
      p_venta_id: venta.id,
      p_motivo: 'Error de carga del cliente',
      p_idempotency_key: crypto.randomUUID(),
    });
    assert.ifError(aErr);
    assert.ok(anulada);
    assert.equal(anulada.estado, 'anulada');
    assert.equal(anulada.anulada_por, owner.id);
    assert.equal(anulada.motivo_anulacion, 'Error de carga del cliente');
    assert.ok(anulada.anulada_at);

    // Stock restaurado a 6
    const { data: prodAfter } = await admin.from('productos').select('stock').eq('id', prod.id).single();
    assert.equal(prodAfter?.stock, 6);

    // Saldo de cuaderno restaurado a 0
    const { data: cliAfter } = await admin
      .from('cuaderno_contactos')
      .select('saldo_fiado')
      .eq('id', cliente.id)
      .single();
    assert.equal(Number(cliAfter?.saldo_fiado), 0);

    // Movimiento de kardex de anulación registrado
    const { data: movs } = await admin
      .from('movimientos_stock')
      .select('*')
      .eq('producto_id', prod.id)
      .eq('tipo', 'anulacion');
    assert.equal(movs?.length, 1);
    assert.equal(movs?.[0]?.cantidad, 2);
    assert.equal(movs?.[0]?.stock_resultante, 6);

    // Re-anular con otra clave falla con VENTA_YA_ANULADA
    const { error: secondVoidErr } = await owner.client.rpc('anular_venta', {
      p_venta_id: venta.id,
      p_motivo: 'Intento duplicado',
      p_idempotency_key: crypto.randomUUID(),
    });
    assert.ok(secondVoidErr);
    assert.match(secondVoidErr.message, /VENTA_YA_ANULADA/i);
  });
});
