-- =============================================================================
--  Gestor Kioscos · Fase B — Endurecimiento de Seguridad, RLS forzado y RBAC
--
--  1. Helpers STABLE SECURITY DEFINER (`SET search_path = public, pg_temp`)
--     para validar pertenencia (`auth.uid()`) y roles (`owner`, `admin`, `cajero`).
--  2. ENABLE + FORCE ROW LEVEL SECURITY en TODAS las tablas del esquema `public`.
--  3. Aislamiento multi-tenant estricto (Kiosco A nunca lee ni escribe Kiosco B).
--  4. RBAC en catálogo (`productos`): INSERT/UPDATE/DELETE sólo `owner` y `admin`;
--     `cajero` es estrictamente solo lectura.
--  5. Bloqueo total de mutaciones directas (INSERT/UPDATE/DELETE) en tablas
--     económicas (`ventas`, `venta_items`, `movimientos_stock`, `cajas`, `compras`,
--     `compra_items`, `cuaderno_movimientos`, `operaciones_idempotentes`,
--     `kiosco_secuencias`, `scanner_sesiones`).
--  6. Restricción RBAC dentro del cuerpo de RPCs críticas (`anular_venta`,
--     `ajustar_stock`, `registrar_compra` sólo `owner`/`admin`).
--  7. Endurecimiento de TODAS las funciones SECURITY DEFINER existentes con
--     `SET search_path = public, pg_temp`, chequeo interno de pertenencia,
--     `REVOKE ALL FROM PUBLIC, anon` y `GRANT EXECUTE TO authenticated`.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Helpers de pertenencia y rol (STABLE SECURITY DEFINER)
-- ---------------------------------------------------------------------------
create or replace function public.mis_kioscos()
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.kiosco_id
    from public.kiosco_miembros m
   where m.user_id = (select auth.uid())
$$;

create or replace function public.mis_kioscos_admin()
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.kiosco_id
    from public.kiosco_miembros m
   where m.user_id = (select auth.uid())
     and m.rol in ('owner', 'admin')
$$;

create or replace function public.mis_kioscos_owner()
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.kiosco_id
    from public.kiosco_miembros m
   where m.user_id = (select auth.uid())
     and m.rol = 'owner'
$$;

create or replace function public.es_miembro(p_kiosco_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.kiosco_miembros m
     where m.kiosco_id = p_kiosco_id
       and m.user_id = (select auth.uid())
  )
$$;

create or replace function public.es_admin(p_kiosco_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.kiosco_miembros m
     where m.kiosco_id = p_kiosco_id
       and m.user_id = (select auth.uid())
       and m.rol in ('owner', 'admin')
  )
$$;

create or replace function public.es_owner(p_kiosco_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.kiosco_miembros m
     where m.kiosco_id = p_kiosco_id
       and m.user_id = (select auth.uid())
       and m.rol = 'owner'
  )
$$;

create or replace function public.mi_rol_en_kiosco(p_kiosco_id uuid)
returns public.rol_miembro
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.rol
    from public.kiosco_miembros m
   where m.kiosco_id = p_kiosco_id
     and m.user_id = (select auth.uid())
   limit 1
$$;

create or replace function public.tiene_rol(
  p_kiosco_id uuid,
  p_roles     public.rol_miembro[]
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.kiosco_miembros m
     where m.kiosco_id = p_kiosco_id
       and m.user_id = (select auth.uid())
       and m.rol = any(p_roles)
  )
$$;

-- ---------------------------------------------------------------------------
-- 2. Habilitar y FORZAR RLS en TODAS las tablas del esquema `public`
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select tablename
      from pg_catalog.pg_tables
     where schemaname = 'public'
  loop
    execute format('alter table public.%I enable row level security', r.tablename);
    execute format('alter table public.%I force row level security', r.tablename);
    execute format('revoke all on table public.%I from public, anon, authenticated', r.tablename);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Políticas RLS y privilegios mínimos por tabla
-- ---------------------------------------------------------------------------

-- kioscos: lectura a miembros, edición sólo owner/admin, creación sólo vía RPC crear_kiosco
drop policy if exists kioscos_select on public.kioscos;
create policy kioscos_select on public.kioscos
  for select to authenticated
  using (id in (select public.mis_kioscos()));

drop policy if exists kioscos_update on public.kioscos;
create policy kioscos_update on public.kioscos
  for update to authenticated
  using (id in (select public.mis_kioscos_admin()))
  with check (id in (select public.mis_kioscos_admin()));

grant select on public.kioscos to authenticated;
grant update (nombre, moneda, zona_horaria) on public.kioscos to authenticated;

-- kiosco_miembros: lectura a miembros, gestión del equipo exclusivamente owner
drop policy if exists miembros_select on public.kiosco_miembros;
create policy miembros_select on public.kiosco_miembros
  for select to authenticated
  using (kiosco_id in (select public.mis_kioscos()));

drop policy if exists miembros_insert on public.kiosco_miembros;
create policy miembros_insert on public.kiosco_miembros
  for insert to authenticated
  with check (kiosco_id in (select public.mis_kioscos_owner()));

drop policy if exists miembros_update on public.kiosco_miembros;
create policy miembros_update on public.kiosco_miembros
  for update to authenticated
  using (kiosco_id in (select public.mis_kioscos_owner()))
  with check (kiosco_id in (select public.mis_kioscos_owner()));

drop policy if exists miembros_delete on public.kiosco_miembros;
create policy miembros_delete on public.kiosco_miembros
  for delete to authenticated
  using (kiosco_id in (select public.mis_kioscos_owner()));

grant select, insert, update, delete on public.kiosco_miembros to authenticated;

-- productos: cajero sólo lectura; INSERT/UPDATE/DELETE exclusivamente owner y admin.
-- Además, `stock` sigue excluido del GRANT UPDATE (sólo cambia vía RPCs).
drop policy if exists productos_select on public.productos;
create policy productos_select on public.productos
  for select to authenticated
  using (kiosco_id in (select public.mis_kioscos()));

drop policy if exists productos_insert on public.productos;
create policy productos_insert on public.productos
  for insert to authenticated
  with check (kiosco_id in (select public.mis_kioscos_admin()));

drop policy if exists productos_update on public.productos;
create policy productos_update on public.productos
  for update to authenticated
  using (kiosco_id in (select public.mis_kioscos_admin()))
  with check (kiosco_id in (select public.mis_kioscos_admin()));

drop policy if exists productos_delete on public.productos;
create policy productos_delete on public.productos
  for delete to authenticated
  using (kiosco_id in (select public.mis_kioscos_admin()));

grant select, insert, delete on public.productos to authenticated;
grant update (codigo_barras, sku, nombre, categoria, precio_costo, precio_venta,
              stock_minimo, activo, imagen_url)
  on public.productos to authenticated;

-- gastos: miembros consultan y registran gastos operativos; sólo admin/owner edita o elimina
drop policy if exists gastos_select on public.gastos;
create policy gastos_select on public.gastos
  for select to authenticated
  using (kiosco_id in (select public.mis_kioscos()));

drop policy if exists gastos_insert on public.gastos;
create policy gastos_insert on public.gastos
  for insert to authenticated
  with check (kiosco_id in (select public.mis_kioscos()));

drop policy if exists gastos_update on public.gastos;
create policy gastos_update on public.gastos
  for update to authenticated
  using (kiosco_id in (select public.mis_kioscos_admin()))
  with check (kiosco_id in (select public.mis_kioscos_admin()));

drop policy if exists gastos_delete on public.gastos;
create policy gastos_delete on public.gastos
  for delete to authenticated
  using (kiosco_id in (select public.mis_kioscos_admin()));

grant select on public.gastos to authenticated;
grant insert (kiosco_id, fecha, categoria, concepto, monto, metodo_pago, comprobante, notas)
  on public.gastos to authenticated;
grant update (fecha, categoria, concepto, monto, metodo_pago, comprobante, notas)
  on public.gastos to authenticated;
grant delete on public.gastos to authenticated;

-- cuaderno_contactos: miembros operan contactos, pero `saldo_fiado` NO es editable
-- directamente desde el cliente (sólo vía registrar_movimiento_cuaderno / registrar_venta / anular_venta)
drop policy if exists cuaderno_contactos_select on public.cuaderno_contactos;
create policy cuaderno_contactos_select on public.cuaderno_contactos
  for select to authenticated
  using (kiosco_id in (select public.mis_kioscos()));

drop policy if exists cuaderno_contactos_insert on public.cuaderno_contactos;
create policy cuaderno_contactos_insert on public.cuaderno_contactos
  for insert to authenticated
  with check (kiosco_id in (select public.mis_kioscos()));

drop policy if exists cuaderno_contactos_update on public.cuaderno_contactos;
create policy cuaderno_contactos_update on public.cuaderno_contactos
  for update to authenticated
  using (kiosco_id in (select public.mis_kioscos()))
  with check (kiosco_id in (select public.mis_kioscos()));

drop policy if exists cuaderno_contactos_delete on public.cuaderno_contactos;
create policy cuaderno_contactos_delete on public.cuaderno_contactos
  for delete to authenticated
  using (kiosco_id in (select public.mis_kioscos_admin()));

grant select, delete on public.cuaderno_contactos to authenticated;
grant insert (kiosco_id, tipo, nombre, telefono, notas, activo)
  on public.cuaderno_contactos to authenticated;
grant update (nombre, telefono, notas, activo)
  on public.cuaderno_contactos to authenticated;

-- Tablas económicas y operativas: SÓLO LECTURA desde cliente; toda escritura
-- debe atravesar una RPC validada. Sin políticas de INSERT/UPDATE/DELETE.
do $$
declare
  t text;
begin
  foreach t in array array[
    'cajas',
    'ventas',
    'venta_items',
    'compras',
    'compra_items',
    'movimientos_stock',
    'cuaderno_movimientos',
    'scanner_sesiones'
  ] loop
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (kiosco_id in (select public.mis_kioscos()))',
      t || '_select', t
    );
    execute format('grant select on table public.%I to authenticated', t);
  end loop;
end $$;

-- Tablas internas (operaciones_idempotentes, kiosco_secuencias):
-- Sin ningún GRANT ni política permisiva para authenticated/anon (acceso 100% interno vía RPC).

-- ---------------------------------------------------------------------------
-- 4. Restricción RBAC dentro de RPCs críticas (`owner` / `admin` únicamente)
-- ---------------------------------------------------------------------------

-- anular_venta: exige rol owner o admin dentro del cuerpo de la RPC
create or replace function public.anular_venta(
  p_venta_id        uuid,
  p_motivo          text,
  p_idempotency_key text default null
) returns public.ventas
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid       uuid := (select auth.uid());
  v_idem_key  text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_cached    record;
  v_venta     public.ventas;
  v_estado    public.estado_caja;
  v_item      record;
  v_new_stock integer;
  v_motivo    text := btrim(coalesce(p_motivo, ''));
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión' using errcode = '28000';
  end if;

  select * into v_venta
    from public.ventas
   where id = p_venta_id
   for update;

  if not found or not public.es_miembro(v_venta.kiosco_id) then
    raise exception 'Venta no encontrada' using errcode = 'P0002';
  end if;

  if not public.es_admin(v_venta.kiosco_id) then
    raise exception 'PERMISO_DENEGADO: Sólo un owner o admin puede anular ventas'
      using errcode = '42501';
  end if;

  if v_idem_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_venta.kiosco_id::text || ':idem:' || v_idem_key, 991));

    select operacion, respuesta into v_cached
      from public.operaciones_idempotentes
     where kiosco_id = v_venta.kiosco_id
       and idempotency_key = v_idem_key;

    if found then
      if v_cached.operacion <> 'anular_venta' then
        raise exception 'La clave de idempotencia ya fue usada para otra operación' using errcode = '22023';
      end if;
      return jsonb_populate_record(null::public.ventas, v_cached.respuesta);
    end if;
  end if;

  if v_venta.estado = 'anulada' then
    raise exception 'VENTA_YA_ANULADA: La venta ya está anulada' using errcode = 'P0001';
  end if;

  if char_length(v_motivo) < 3 then
    raise exception 'Indicá el motivo de la anulación' using errcode = '22023';
  end if;

  select estado into v_estado
    from public.cajas
   where id = v_venta.caja_id
   for share;

  if v_estado <> 'abierta' then
    raise exception 'No se puede anular una venta de una caja ya cerrada' using errcode = 'P0001';
  end if;

  update public.ventas
     set estado = 'anulada',
         anulada_at = now(),
         anulada_por = v_uid,
         motivo_anulacion = v_motivo
   where id = p_venta_id
  returning * into v_venta;

  for v_item in
    with items_agrupados as (
      select vi.producto_id, sum(vi.cantidad)::integer as cantidad
        from public.venta_items vi
       where vi.venta_id = p_venta_id
         and vi.producto_id is not null
       group by vi.producto_id
    )
    select p.id as producto_id, ia.cantidad
      from public.productos p
      join items_agrupados ia on ia.producto_id = p.id
     where p.kiosco_id = v_venta.kiosco_id
     order by p.id asc
     for update of p
  loop
    update public.productos
       set stock = stock + v_item.cantidad
     where id = v_item.producto_id
    returning stock into v_new_stock;

    insert into public.movimientos_stock
      (kiosco_id, producto_id, tipo, cantidad, stock_resultante, referencia_id, motivo, usuario_id)
    values
      (v_venta.kiosco_id, v_item.producto_id, 'anulacion', v_item.cantidad, v_new_stock,
       p_venta_id, v_motivo, v_uid);
  end loop;

  if v_venta.es_fiado and v_venta.cliente_id is not null then
    perform 1
      from public.cuaderno_contactos
     where id = v_venta.cliente_id
       and kiosco_id = v_venta.kiosco_id
     for update;

    if found then
      update public.cuaderno_contactos
         set saldo_fiado = saldo_fiado - v_venta.total
       where id = v_venta.cliente_id;

      if v_venta.total > 0 then
        insert into public.cuaderno_movimientos
          (kiosco_id, contacto_id, tipo, monto, descripcion, venta_id, usuario_id)
        values
          (v_venta.kiosco_id, v_venta.cliente_id, 'pago', v_venta.total,
           'Anulación venta #' || v_venta.numero || ': ' || v_motivo,
           v_venta.id, v_uid);
      end if;
    end if;
  end if;

  if v_idem_key is not null then
    insert into public.operaciones_idempotentes
      (kiosco_id, idempotency_key, operacion, respuesta)
    values
      (v_venta.kiosco_id, v_idem_key, 'anular_venta', to_jsonb(v_venta));
  end if;

  return v_venta;
end $$;

-- ajustar_stock: exige rol owner o admin dentro del cuerpo de la RPC
create or replace function public.ajustar_stock(
  p_producto_id     uuid,
  p_stock_nuevo     integer default null,
  p_motivo          text default null,
  p_idempotency_key text default null,
  p_delta           integer default null
) returns public.productos
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid        uuid := (select auth.uid());
  v_idem_key   text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_cached     record;
  v_prod       public.productos;
  v_delta      integer;
  v_new_stock  integer;
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión' using errcode = '28000';
  end if;

  select * into v_prod
    from public.productos
   where id = p_producto_id
   for update;

  if not found or not public.es_miembro(v_prod.kiosco_id) then
    raise exception 'Producto no encontrado' using errcode = 'P0002';
  end if;

  if not public.es_admin(v_prod.kiosco_id) then
    raise exception 'PERMISO_DENEGADO: Sólo un owner o admin puede ajustar el stock manualmente'
      using errcode = '42501';
  end if;

  if v_idem_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_prod.kiosco_id::text || ':idem:' || v_idem_key, 991));

    select operacion, respuesta into v_cached
      from public.operaciones_idempotentes
     where kiosco_id = v_prod.kiosco_id
       and idempotency_key = v_idem_key;

    if found then
      if v_cached.operacion <> 'ajustar_stock' then
        raise exception 'La clave de idempotencia ya fue usada para otra operación' using errcode = '22023';
      end if;
      return jsonb_populate_record(null::public.productos, v_cached.respuesta);
    end if;
  end if;

  if (p_stock_nuevo is null and p_delta is null) or (p_stock_nuevo is not null and p_delta is not null) then
    raise exception 'Indicá p_stock_nuevo o p_delta (sólo uno de los dos)' using errcode = '22023';
  end if;

  if p_delta is not null then
    v_delta := p_delta;
    v_new_stock := v_prod.stock + v_delta;
  else
    v_new_stock := p_stock_nuevo;
    v_delta := p_stock_nuevo - v_prod.stock;
  end if;

  if v_new_stock < 0 then
    raise exception 'STOCK_NEGATIVO: El stock no puede quedar negativo (actual: %, delta: %)',
      v_prod.stock, v_delta
      using errcode = 'P0001';
  end if;

  if v_delta <> 0 then
    update public.productos
       set stock = v_new_stock
     where id = p_producto_id
    returning * into v_prod;

    insert into public.movimientos_stock
      (kiosco_id, producto_id, tipo, cantidad, stock_resultante, referencia_id, motivo, usuario_id)
    values
      (v_prod.kiosco_id, p_producto_id, 'ajuste', v_delta, v_prod.stock, null,
       nullif(btrim(p_motivo), ''), v_uid);
  end if;

  if v_idem_key is not null then
    insert into public.operaciones_idempotentes
      (kiosco_id, idempotency_key, operacion, respuesta)
    values
      (v_prod.kiosco_id, v_idem_key, 'ajustar_stock', to_jsonb(v_prod));
  end if;

  return v_prod;
end $$;

-- registrar_compra: exige rol owner o admin (modifica costos y stock)
create or replace function public.registrar_compra(
  p_kiosco_id   uuid,
  p_items       jsonb,
  p_proveedor   text default null,
  p_metodo_pago public.metodo_pago default 'efectivo',
  p_comprobante text default null,
  p_notas       text default null
) returns public.compras
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid         uuid := (select auth.uid());
  v_compra      public.compras;
  v_pedidos     integer;
  v_encontrados integer;
  v_total       numeric(12,2);
begin
  if v_uid is null or not public.es_miembro(p_kiosco_id) then
    raise exception 'No tenés acceso a este kiosco' using errcode = '42501';
  end if;
  if not public.es_admin(p_kiosco_id) then
    raise exception 'PERMISO_DENEGADO: Sólo un owner o admin puede registrar compras'
      using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'La compra no tiene productos' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) e
     where (e ->> 'producto_id') is null
        or coalesce((e ->> 'cantidad')::integer, 0) <= 0
        or coalesce((e ->> 'costo_unitario')::numeric, -1) < 0
  ) then
    raise exception 'Cada ítem necesita producto_id, cantidad > 0 y costo_unitario >= 0' using errcode = '22023';
  end if;

  select count(*) into v_pedidos from jsonb_array_elements(p_items);
  select count(*), coalesce(sum(round((e ->> 'cantidad')::integer * (e ->> 'costo_unitario')::numeric, 2)), 0)
    into v_encontrados, v_total
    from jsonb_array_elements(p_items) e
    join public.productos p
      on p.id = (e ->> 'producto_id')::uuid and p.kiosco_id = p_kiosco_id and p.activo;
  if v_encontrados <> v_pedidos then
    raise exception 'Algún producto no existe o fue dado de baja' using errcode = 'P0001';
  end if;

  insert into public.compras (kiosco_id, proveedor, comprobante, metodo_pago, total, notas, usuario_id)
  values (p_kiosco_id, nullif(btrim(p_proveedor), ''), nullif(btrim(p_comprobante), ''),
          p_metodo_pago, v_total, nullif(btrim(p_notas), ''), v_uid)
  returning * into v_compra;

  insert into public.compra_items (compra_id, kiosco_id, producto_id, nombre, cantidad, costo_unitario)
  select v_compra.id, p_kiosco_id, p.id, p.nombre,
         (e ->> 'cantidad')::integer, round((e ->> 'costo_unitario')::numeric, 2)
    from jsonb_array_elements(p_items) e
    join public.productos p
      on p.id = (e ->> 'producto_id')::uuid and p.kiosco_id = p_kiosco_id and p.activo;

  return v_compra;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Endurecimiento de TODAS las funciones SECURITY DEFINER existentes
--    (`SET search_path = public, pg_temp` + REVOKE PUBLIC, anon + GRANT)
-- ---------------------------------------------------------------------------

-- Función obsoleta del trigger anterior de venta_items
drop function if exists public.tg_venta_item_stock();

alter function public.crear_kiosco(text, text, text)
  set search_path = public, pg_temp;
alter function public.abrir_caja(uuid, numeric)
  set search_path = public, pg_temp;
alter function public.resumen_caja(uuid)
  set search_path = public, pg_temp;
alter function public.registrar_movimiento_cuaderno(uuid, text, numeric, text)
  set search_path = public, pg_temp;
alter function public.resumen_ventas(uuid, timestamptz, timestamptz)
  set search_path = public, pg_temp;
alter function public.estadisticas_negocio(uuid, timestamptz, timestamptz, timestamptz, timestamptz, integer)
  set search_path = public, pg_temp;
alter function public.abrir_sesion_scanner(uuid)
  set search_path = public, pg_temp;
alter function public.resolver_sesion_scanner(text)
  set search_path = public, pg_temp;
alter function public.cerrar_sesion_scanner(uuid)
  set search_path = public, pg_temp;
alter function public.puede_usar_canal_scanner(text)
  set search_path = public, pg_temp;
alter function public._aplicar_stock(uuid, integer, public.tipo_mov_stock, uuid, text)
  set search_path = public, pg_temp;
alter function public._items_venta(uuid, jsonb)
  set search_path = public, pg_temp;
alter function public.tg_set_updated_at()
  set search_path = public, pg_temp;
alter function public.tg_producto_stock_inicial()
  set search_path = public, pg_temp;
alter function public.tg_compra_item_stock()
  set search_path = public, pg_temp;
alter function public.tg_asignar_caja_abierta()
  set search_path = public, pg_temp;
alter function public.tg_kiosco_init_secuencia()
  set search_path = public, pg_temp;

-- Helpers de RLS: sólo authenticated
revoke all on function
  public.mis_kioscos(),
  public.mis_kioscos_admin(),
  public.mis_kioscos_owner(),
  public.es_miembro(uuid),
  public.es_admin(uuid),
  public.es_owner(uuid),
  public.mi_rol_en_kiosco(uuid),
  public.tiene_rol(uuid, public.rol_miembro[])
from public, anon;

grant execute on function
  public.mis_kioscos(),
  public.mis_kioscos_admin(),
  public.mis_kioscos_owner(),
  public.es_miembro(uuid),
  public.es_admin(uuid),
  public.es_owner(uuid),
  public.mi_rol_en_kiosco(uuid),
  public.tiene_rol(uuid, public.rol_miembro[])
to authenticated;

-- Todas las RPCs de negocio y escáner: REVOKE PUBLIC/anon, GRANT authenticated
revoke all on function
  public.crear_kiosco(text, text, text),
  public.abrir_caja(uuid, numeric),
  public.cerrar_caja(uuid, numeric, text, text),
  public.resumen_caja(uuid),
  public.registrar_venta(uuid, jsonb, public.metodo_pago, numeric, numeric, text, uuid, text),
  public.anular_venta(uuid, text, text),
  public.registrar_compra(uuid, jsonb, text, public.metodo_pago, text, text),
  public.ajustar_stock(uuid, integer, text, text, integer),
  public.registrar_movimiento_cuaderno(uuid, text, numeric, text),
  public.resumen_ventas(uuid, timestamptz, timestamptz),
  public.estadisticas_negocio(uuid, timestamptz, timestamptz, timestamptz, timestamptz, integer),
  public.abrir_sesion_scanner(uuid),
  public.resolver_sesion_scanner(text),
  public.cerrar_sesion_scanner(uuid),
  public.puede_usar_canal_scanner(text)
from public, anon;

grant execute on function
  public.crear_kiosco(text, text, text),
  public.abrir_caja(uuid, numeric),
  public.cerrar_caja(uuid, numeric, text, text),
  public.resumen_caja(uuid),
  public.registrar_venta(uuid, jsonb, public.metodo_pago, numeric, numeric, text, uuid, text),
  public.anular_venta(uuid, text, text),
  public.registrar_compra(uuid, jsonb, text, public.metodo_pago, text, text),
  public.ajustar_stock(uuid, integer, text, text, integer),
  public.registrar_movimiento_cuaderno(uuid, text, numeric, text),
  public.resumen_ventas(uuid, timestamptz, timestamptz),
  public.estadisticas_negocio(uuid, timestamptz, timestamptz, timestamptz, timestamptz, integer),
  public.abrir_sesion_scanner(uuid),
  public.resolver_sesion_scanner(text),
  public.cerrar_sesion_scanner(uuid),
  public.puede_usar_canal_scanner(text)
to authenticated;

-- Funciones internas y de trigger: nadie fuera del motor puede invocarlas
revoke all on function
  public._aplicar_stock(uuid, integer, public.tipo_mov_stock, uuid, text),
  public._items_venta(uuid, jsonb),
  public.tg_set_updated_at(),
  public.tg_producto_stock_inicial(),
  public.tg_compra_item_stock(),
  public.tg_asignar_caja_abierta(),
  public.tg_kiosco_init_secuencia()
from public, anon, authenticated;
