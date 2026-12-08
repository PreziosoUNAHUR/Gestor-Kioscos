import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import {
  addKioscoMember,
  cleanupTestResources,
  createAdminClient,
  createAnonClient,
  createTestUser,
  type TestUser,
  type TypedClient,
} from './helpers/supabase';

describe('Integración PostgreSQL: Seguridad RLS y RBAC Multi-Tenant', () => {
  let admin: TypedClient;
  let anon: TypedClient;
  let ownerA: TestUser;
  let adminA: TestUser;
  let cajeroA: TestUser;
  let ownerB: TestUser;

  let kioscoAId: string;
  let kioscoBId: string;
  let cajaAId: string;
  let productoAId: string;
  let ventaAId: string;
  let clienteAId: string;

  const createdKioscos: string[] = [];
  const createdUsers: string[] = [];

  before(async () => {
    admin = createAdminClient();
    anon = createAnonClient();

    ownerA = await createTestUser(admin, 'rls-owner-a');
    adminA = await createTestUser(admin, 'rls-admin-a');
    cajeroA = await createTestUser(admin, 'rls-cajero-a');
    ownerB = await createTestUser(admin, 'rls-owner-b');
    createdUsers.push(ownerA.id, adminA.id, cajeroA.id, ownerB.id);

    const { data: kA, error: kAErr } = await ownerA.client.rpc('crear_kiosco', {
      p_nombre: 'Kiosco A Seguro',
    });
    assert.ifError(kAErr);
    assert.ok(kA);
    kioscoAId = kA.id;
    createdKioscos.push(kioscoAId);

    await addKioscoMember(admin, kioscoAId, adminA.id, 'admin');
    await addKioscoMember(admin, kioscoAId, cajeroA.id, 'cajero');

    const { data: kB, error: kBErr } = await ownerB.client.rpc('crear_kiosco', {
      p_nombre: 'Kiosco B Ajeno',
    });
    assert.ifError(kBErr);
    assert.ok(kB);
    kioscoBId = kB.id;
    createdKioscos.push(kioscoBId);

    const { data: cajaA, error: cAErr } = await ownerA.client.rpc('abrir_caja', {
      p_kiosco_id: kioscoAId,
      p_monto_inicial: 3000,
    });
    assert.ifError(cAErr);
    assert.ok(cajaA);
    cajaAId = cajaA.id;

    const { data: prodA, error: pAErr } = await ownerA.client
      .from('productos')
      .insert({
        kiosco_id: kioscoAId,
        nombre: 'Chocolate Confidencial',
        precio_costo: 500,
        precio_venta: 1200,
        stock: 20,
      })
      .select('*')
      .single();
    assert.ifError(pAErr);
    assert.ok(prodA);
    productoAId = prodA.id;

    const { data: cliA, error: clAErr } = await ownerA.client
      .from('cuaderno_contactos')
      .insert({
        kiosco_id: kioscoAId,
        tipo: 'cliente',
        nombre: 'Cliente Privado A',
      })
      .select('*')
      .single();
    assert.ifError(clAErr);
    assert.ok(cliA);
    clienteAId = cliA.id;

    const { data: ventaA, error: vAErr } = await cajeroA.client.rpc('registrar_venta', {
      p_kiosco_id: kioscoAId,
      p_items: [{ producto_id: productoAId, cantidad: 1 }],
      p_metodo_pago: 'efectivo',
      p_idempotency_key: crypto.randomUUID(),
    });
    assert.ifError(vAErr);
    assert.ok(ventaA);
    ventaAId = ventaA.id;
  });

  after(async () => {
    await cleanupTestResources(admin, { kioscoIds: createdKioscos, userIds: createdUsers });
  });

  it('aisla estrictamente Kiosco A de Kiosco B en lecturas directas y RPCs', async () => {
    // Lecturas directas de Owner B sobre tablas de Kiosco A deben retornar 0 filas
    const [kioscos, productos, cajas, ventas, ventaItems, movs, cuaderno] = await Promise.all([
      ownerB.client.from('kioscos').select('*').eq('id', kioscoAId),
      ownerB.client.from('productos').select('*').eq('kiosco_id', kioscoAId),
      ownerB.client.from('cajas').select('*').eq('kiosco_id', kioscoAId),
      ownerB.client.from('ventas').select('*').eq('kiosco_id', kioscoAId),
      ownerB.client.from('venta_items').select('*').eq('kiosco_id', kioscoAId),
      ownerB.client.from('movimientos_stock').select('*').eq('kiosco_id', kioscoAId),
      ownerB.client.from('cuaderno_contactos').select('*').eq('kiosco_id', kioscoAId),
    ]);

    assert.equal(kioscos.data?.length ?? 0, 0);
    assert.equal(productos.data?.length ?? 0, 0);
    assert.equal(cajas.data?.length ?? 0, 0);
    assert.equal(ventas.data?.length ?? 0, 0);
    assert.equal(ventaItems.data?.length ?? 0, 0);
    assert.equal(movs.data?.length ?? 0, 0);
    assert.equal(cuaderno.data?.length ?? 0, 0);

    // Escritura directa de Owner B hacia Kiosco A bloqueada por RLS
    const { error: crossInsertErr } = await ownerB.client.from('productos').insert({
      kiosco_id: kioscoAId,
      nombre: 'Inyección Cross-Tenant',
      precio_venta: 10,
      stock: 5,
    });
    assert.ok(crossInsertErr, 'Owner B no puede insertar productos en Kiosco A');

    // RPCs cross-tenant bloqueadas
    const { error: crossSaleErr } = await ownerB.client.rpc('registrar_venta', {
      p_kiosco_id: kioscoAId,
      p_items: [{ producto_id: productoAId, cantidad: 1 }],
      p_metodo_pago: 'efectivo',
      p_idempotency_key: crypto.randomUUID(),
    });
    assert.ok(crossSaleErr, 'Owner B no puede registrar ventas en Kiosco A');

    const { error: crossStatsErr } = await ownerB.client.rpc('estadisticas_negocio', {
      p_kiosco_id: kioscoAId,
      p_desde: new Date(Date.now() - 86_400_000).toISOString(),
      p_hasta: new Date().toISOString(),
    });
    assert.ok(crossStatsErr, 'Owner B no puede consultar estadísticas de Kiosco A');

    const { error: crossVoidErr } = await ownerB.client.rpc('anular_venta', {
      p_venta_id: ventaAId,
      p_motivo: 'Intento cross-tenant',
    });
    assert.ok(crossVoidErr, 'Owner B no puede anular ventas de Kiosco A');

    const { error: crossCloseErr } = await ownerB.client.rpc('cerrar_caja', {
      p_caja_id: cajaAId,
      p_efectivo_contado: 0,
    });
    assert.ok(crossCloseErr, 'Owner B no puede cerrar la caja de Kiosco A');
  });

  it('restringe al cajero a solo lectura en catálogo y bloquea anular_venta / ajustar_stock', async () => {
    // Cajero SÍ puede leer productos
    const { data: list, error: listErr } = await cajeroA.client
      .from('productos')
      .select('id, precio_venta')
      .eq('id', productoAId);
    assert.ifError(listErr);
    assert.equal(list?.length, 1);

    // Cajero NO puede insertar un producto
    const { error: insErr } = await cajeroA.client.from('productos').insert({
      kiosco_id: kioscoAId,
      nombre: 'Producto No Autorizado',
      precio_venta: 100,
      stock: 5,
    });
    assert.ok(insErr, 'Cajero no puede crear productos');

    // Cajero NO puede modificar el precio de un producto
    const { data: updRows, error: updErr } = await cajeroA.client
      .from('productos')
      .update({ precio_venta: 1 })
      .eq('id', productoAId)
      .select('id, precio_venta');
    assert.equal(updRows?.length ?? 0, 0, 'Cajero no puede actualizar precios de productos');
    if (updErr) assert.ok(updErr);

    const { data: checkProd } = await admin
      .from('productos')
      .select('precio_venta')
      .eq('id', productoAId)
      .single();
    assert.equal(Number(checkProd?.precio_venta), 1200, 'El precio no debe haber sido alterado');

    // Cajero NO puede ajustar stock manual
    const { error: adjErr } = await cajeroA.client.rpc('ajustar_stock', {
      p_producto_id: productoAId,
      p_delta: -5,
      p_motivo: 'Intento de cajero',
      p_idempotency_key: crypto.randomUUID(),
    });
    assert.ok(adjErr, 'Cajero no puede ejecutar ajustar_stock');
    assert.match(adjErr.message, /PERMISO_DENEGADO/i);

    // Cajero NO puede anular ventas
    const { error: voidErr } = await cajeroA.client.rpc('anular_venta', {
      p_venta_id: ventaAId,
      p_motivo: 'Intento de cajero',
      p_idempotency_key: crypto.randomUUID(),
    });
    assert.ok(voidErr, 'Cajero no puede ejecutar anular_venta');
    assert.match(voidErr.message, /PERMISO_DENEGADO/i);

    // Admin SÍ puede actualizar precio y ajustar stock
    const { data: adminAdj, error: adminAdjErr } = await adminA.client.rpc('ajustar_stock', {
      p_producto_id: productoAId,
      p_delta: 5,
      p_motivo: 'Reposición de prueba',
      p_idempotency_key: crypto.randomUUID(),
    });
    assert.ifError(adminAdjErr);
    assert.equal(adminAdj?.stock, 24);
  });

  it('bloquea mutaciones directas en tablas económicas y columnas protegidas incluso para owner', async () => {
    // INSERT directo en ventas bloqueado (owner y cajero)
    const { error: rawVentaOwner } = await ownerA.client.from('ventas').insert({
      kiosco_id: kioscoAId,
      caja_id: cajaAId,
      numero: 9999,
      subtotal: 100,
      descuento: 0,
      total: 100,
    });
    assert.ok(rawVentaOwner, 'Owner no puede insertar directamente en ventas');

    const { error: rawVentaCajero } = await cajeroA.client.from('ventas').insert({
      kiosco_id: kioscoAId,
      caja_id: cajaAId,
      numero: 9998,
      subtotal: 100,
      descuento: 0,
      total: 100,
    });
    assert.ok(rawVentaCajero, 'Cajero no puede insertar directamente en ventas');

    // INSERT directo en venta_items y movimientos_stock bloqueado
    const { error: rawItem } = await ownerA.client.from('venta_items').insert({
      venta_id: ventaAId,
      kiosco_id: kioscoAId,
      producto_id: productoAId,
      nombre: 'Inyección',
      cantidad: 1,
      precio_unitario: 1,
    });
    assert.ok(rawItem, 'No se permite INSERT directo en venta_items');

    const { error: rawMov } = await ownerA.client.from('movimientos_stock').insert({
      kiosco_id: kioscoAId,
      producto_id: productoAId,
      tipo: 'ajuste',
      cantidad: 100,
      stock_resultante: 999,
    });
    assert.ok(rawMov, 'No se permite INSERT directo en movimientos_stock');

    // UPDATE directo sobre `productos.stock` o `cuaderno_contactos.saldo_fiado` bloqueado por GRANT de columna
    const { error: stockDirectErr } = await ownerA.client
      .from('productos')
      // @ts-expect-error prueba intencional de columna prohibida
      .update({ stock: 9999 })
      .eq('id', productoAId);
    assert.ok(stockDirectErr, 'UPDATE directo sobre productos.stock debe rechazarse');

    const { error: saldoDirectErr } = await ownerA.client
      .from('cuaderno_contactos')
      .update({ saldo_fiado: 0 })
      .eq('id', clienteAId);
    assert.ok(saldoDirectErr, 'UPDATE directo sobre cuaderno_contactos.saldo_fiado debe rechazarse');

    // Acceso directo a tablas internas bloqueado
    const { error: idemErr } = await ownerA.client
      .from('operaciones_idempotentes')
      .select('*')
      .limit(1);
    assert.ok(idemErr, 'operaciones_idempotentes no debe ser accesible directamente');

    const { error: seqErr } = await ownerA.client
      .from('kiosco_secuencias')
      .select('*')
      .limit(1);
    assert.ok(seqErr, 'kiosco_secuencias no debe ser accesible directamente');
  });

  it('bloquea todo acceso al rol anon (tablas y RPCs)', async () => {
    const { error: anonProdErr } = await anon.from('productos').select('*').limit(1);
    assert.ok(anonProdErr, 'anon no puede leer productos');

    const { error: anonRpcErr } = await anon.rpc('estadisticas_negocio', {
      p_kiosco_id: kioscoAId,
      p_desde: new Date(Date.now() - 86_400_000).toISOString(),
      p_hasta: new Date().toISOString(),
    });
    assert.ok(anonRpcErr, 'anon no puede ejecutar estadisticas_negocio');
  });
});
