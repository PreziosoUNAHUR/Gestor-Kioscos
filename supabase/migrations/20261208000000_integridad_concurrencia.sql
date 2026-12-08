-- =============================================================================
--  Gestor Kioscos · Fase A — Integridad de datos, concurrencia e idempotencia
--
--  1. `operaciones_idempotentes`: almacena respuestas cacheadas por
--     (kiosco_id, idempotency_key) para evitar doble cobro, doble descuento
--     o doble cierre ante reintentos de red.
--  2. `kiosco_secuencias`: numeración correlativa atómica por kiosco sin
--     colisiones bajo concurrencia.
--  3. RPCs atómicas con bloqueo pesimista determinístico (`FOR UPDATE` en orden
--     ascendente de `producto_id` para prevenir deadlocks y overselling):
--       · registrar_venta (con stock >= cantidad, precios server-side,
--         secuencias, cuaderno e idempotencia)
--       · ajustar_stock (soporta p_stock_nuevo o p_delta, impide stock < 0,
--         registra kardex e idempotencia)
--       · cerrar_caja (bloqueo FOR UPDATE, error TURNO_YA_CERRADO, totales
--         server-side e idempotencia)
--       · anular_venta (baja lógica con auditoría, restauración atómica de
--         stock con FOR UPDATE y reversión de saldo en cuaderno)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Tablas de idempotencia y secuencias por kiosco
-- ---------------------------------------------------------------------------
create table if not exists public.operaciones_idempotentes (
  kiosco_id       uuid not null references public.kioscos (id) on delete cascade,
  idempotency_key text not null check (char_length(btrim(idempotency_key)) between 1 and 128),
  operacion       text not null check (char_length(btrim(operacion)) between 1 and 64),
  respuesta       jsonb not null,
  created_at      timestamptz not null default now(),
  primary key (kiosco_id, idempotency_key)
);

create index if not exists operaciones_idempotentes_created_idx
  on public.operaciones_idempotentes (created_at desc);

alter table public.operaciones_idempotentes enable row level security;
revoke all on table public.operaciones_idempotentes from public, anon, authenticated;

create table if not exists public.kiosco_secuencias (
  kiosco_id     uuid primary key references public.kioscos (id) on delete cascade,
  ultimo_ticket bigint not null default 0 check (ultimo_ticket >= 0)
);

alter table public.kiosco_secuencias enable row level security;
revoke all on table public.kiosco_secuencias from public, anon, authenticated;

-- Backfill de secuencias para kioscos existentes
insert into public.kiosco_secuencias (kiosco_id, ultimo_ticket)
select k.id, coalesce((select max(v.numero) from public.ventas v where v.kiosco_id = k.id), 0)
  from public.kioscos k
on conflict (kiosco_id) do update
  set ultimo_ticket = greatest(public.kiosco_secuencias.ultimo_ticket, excluded.ultimo_ticket);

create or replace function public.tg_kiosco_init_secuencia()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.kiosco_secuencias (kiosco_id, ultimo_ticket)
  values (new.id, 0)
  on conflict (kiosco_id) do nothing;
  return new;
end $$;

drop trigger if exists kioscos_init_secuencia on public.kioscos;
create trigger kioscos_init_secuencia after insert on public.kioscos
  for each row execute function public.tg_kiosco_init_secuencia();

-- ---------------------------------------------------------------------------
-- 2. Invariante de stock no negativo y control explícito en RPCs
-- ---------------------------------------------------------------------------
update public.productos set stock = 0 where stock < 0;

do $$
begin
  alter table public.productos
    add constraint productos_stock_no_negativo check (stock >= 0);
exception
  when duplicate_object then null;
end $$;

-- El descuento de stock y el kardex de ventas pasan a ejecutarse de forma
-- explícita y bloqueada (FOR UPDATE ORDER BY id ASC) dentro de registrar_venta.
drop trigger if exists venta_items_stock on public.venta_items;

-- ---------------------------------------------------------------------------
-- 3. RPC: registrar_venta (atómica, idempotente, precios 100% server-side)
-- ---------------------------------------------------------------------------
drop function if exists public.registrar_venta(uuid, jsonb, public.metodo_pago, numeric, numeric, text);
drop function if exists public.registrar_venta(uuid, jsonb, public.metodo_pago, numeric, numeric, text, uuid);
drop function if exists public.registrar_venta(uuid, jsonb, public.metodo_pago, numeric, numeric, text, uuid, text);

create or replace function public.registrar_venta(
  p_kiosco_id       uuid,
  p_items           jsonb,
  p_metodo_pago     public.metodo_pago default 'efectivo',
  p_descuento       numeric default 0,
  p_monto_recibido  numeric default null,
  p_notas           text default null,
  p_cliente_id      uuid default null,
  p_idempotency_key text default null
) returns public.ventas
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid         uuid := (select auth.uid());
  v_idem_key    text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_cached      record;
  v_caja        public.cajas;
  v_venta       public.ventas;
  v_cliente     public.cuaderno_contactos;
  v_prod        record;
  v_pedidos     integer;
  v_encontrados integer := 0;
  v_subtotal    numeric(12,2) := 0;
  v_descuento   numeric(12,2) := round(coalesce(p_descuento, 0), 2);
  v_total       numeric(12,2);
  v_recibido    numeric(12,2);
  v_vuelto      numeric(12,2);
  v_numero      bigint;
  v_new_stock   integer;
begin
  if v_uid is null or not public.es_miembro(p_kiosco_id) then
    raise exception 'No tenés acceso a este kiosco' using errcode = '42501';
  end if;

  -- Idempotencia serializada por (kiosco_id, idempotency_key): si dos reintentos
  -- llegan al mismo milisegundo, el segundo espera al commit del primero y
  -- devuelve la misma respuesta cacheada sin descontar stock dos veces.
  if v_idem_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_kiosco_id::text || ':idem:' || v_idem_key, 991));

    select operacion, respuesta into v_cached
      from public.operaciones_idempotentes
     where kiosco_id = p_kiosco_id
       and idempotency_key = v_idem_key;

    if found then
      if v_cached.operacion <> 'registrar_venta' then
        raise exception 'La clave de idempotencia ya fue usada para otra operación' using errcode = '22023';
      end if;
      return jsonb_populate_record(null::public.ventas, v_cached.respuesta);
    end if;
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'La venta no tiene productos' using errcode = '22023';
  end if;

  if exists (
    select 1
      from jsonb_array_elements(p_items) e
     where (e ->> 'producto_id') is null
        or not ((e ->> 'producto_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
        or coalesce((e ->> 'cantidad')::integer, 0) <= 0
  ) then
    raise exception 'Cada ítem necesita producto_id válido y una cantidad mayor a cero' using errcode = '22023';
  end if;

  if v_descuento < 0 then
    raise exception 'El descuento no puede ser negativo' using errcode = '22023';
  end if;

  -- `FOR SHARE` sobre la caja abierta: evita que un cierre de caja concurrente
  -- cierre el turno mientras esta venta está en curso.
  select * into v_caja
    from public.cajas
   where kiosco_id = p_kiosco_id
     and estado = 'abierta'
   for share;

  if not found then
    raise exception 'No hay una caja abierta. Abrí la caja para vender.' using errcode = 'P0001';
  end if;

  select count(distinct (e ->> 'producto_id')::uuid)
    into v_pedidos
    from jsonb_array_elements(p_items) e;

  -- Bloqueo pesimista en orden ascendente de producto_id para evitar deadlocks
  -- y garantizar ausencia de overselling. Precios y costos se leen siempre
  -- desde `public.productos` (se ignora cualquier precio enviado por el cliente).
  for v_prod in
    with req as (
      select (e ->> 'producto_id')::uuid as producto_id,
             sum((e ->> 'cantidad')::integer)::integer as cantidad
        from jsonb_array_elements(p_items) e
       group by 1
    )
    select p.id, p.nombre, p.codigo_barras, p.precio_venta, p.precio_costo, p.stock, req.cantidad
      from public.productos p
      join req on req.producto_id = p.id
     where p.kiosco_id = p_kiosco_id
       and p.activo
     order by p.id asc
     for update of p
  loop
    v_encontrados := v_encontrados + 1;
    if v_prod.stock < v_prod.cantidad then
      raise exception 'STOCK_INSUFICIENTE: Stock insuficiente para "%" (disponible: %, solicitado: %)',
        v_prod.nombre, v_prod.stock, v_prod.cantidad
        using errcode = 'P0001';
    end if;
    v_subtotal := v_subtotal + round(v_prod.cantidad * v_prod.precio_venta, 2);
  end loop;

  if v_encontrados <> v_pedidos then
    raise exception 'Algún producto no existe o fue dado de baja' using errcode = 'P0001';
  end if;

  if v_descuento > v_subtotal then
    raise exception 'El descuento supera el subtotal' using errcode = 'P0001';
  end if;

  v_total := v_subtotal - v_descuento;

  if p_metodo_pago = 'efectivo' and p_monto_recibido is not null then
    v_recibido := round(p_monto_recibido, 2);
    if v_recibido < v_total then
      raise exception 'El monto recibido es menor al total' using errcode = 'P0001';
    end if;
    v_vuelto := v_recibido - v_total;
  end if;

  if p_cliente_id is not null then
    select * into v_cliente
      from public.cuaderno_contactos
     where id = p_cliente_id
       and kiosco_id = p_kiosco_id
       and tipo = 'cliente'
       and activo
     for update;

    if not found then
      raise exception 'El cliente de fiado no existe o está inactivo' using errcode = 'P0002';
    end if;
  end if;

  -- Incremento atómico de secuencia de ticket por kiosco (sin colisiones)
  insert into public.kiosco_secuencias (kiosco_id, ultimo_ticket)
  values (p_kiosco_id, 1)
  on conflict (kiosco_id)
  do update set ultimo_ticket = public.kiosco_secuencias.ultimo_ticket + 1
  returning ultimo_ticket into v_numero;

  insert into public.ventas
    (kiosco_id, caja_id, numero, subtotal, descuento, total, metodo_pago,
     monto_recibido, vuelto, usuario_id, notas, cliente_id, es_fiado)
  values
    (p_kiosco_id, v_caja.id, v_numero, v_subtotal, v_descuento, v_total, p_metodo_pago,
     v_recibido, v_vuelto, v_uid, nullif(btrim(p_notas), ''),
     p_cliente_id, p_cliente_id is not null)
  returning * into v_venta;

  -- Inserción de ítems, descuento atómico de stock y registro en kardex
  for v_prod in
    with req as (
      select (e ->> 'producto_id')::uuid as producto_id,
             sum((e ->> 'cantidad')::integer)::integer as cantidad
        from jsonb_array_elements(p_items) e
       group by 1
    )
    select p.id, p.nombre, p.codigo_barras, p.precio_venta, p.precio_costo, req.cantidad
      from public.productos p
      join req on req.producto_id = p.id
     where p.kiosco_id = p_kiosco_id
       and p.activo
     order by p.id asc
  loop
    insert into public.venta_items
      (venta_id, kiosco_id, producto_id, nombre, codigo_barras, cantidad, precio_unitario, costo_unitario)
    values
      (v_venta.id, p_kiosco_id, v_prod.id, v_prod.nombre, v_prod.codigo_barras,
       v_prod.cantidad, v_prod.precio_venta, v_prod.precio_costo);

    update public.productos
       set stock = stock - v_prod.cantidad
     where id = v_prod.id
    returning stock into v_new_stock;

    insert into public.movimientos_stock
      (kiosco_id, producto_id, tipo, cantidad, stock_resultante, referencia_id, motivo, usuario_id)
    values
      (p_kiosco_id, v_prod.id, 'venta', -v_prod.cantidad, v_new_stock, v_venta.id, null, v_uid);
  end loop;

  if p_cliente_id is not null then
    update public.cuaderno_contactos
       set saldo_fiado = saldo_fiado + v_total
     where id = p_cliente_id;

    if v_total > 0 then
      insert into public.cuaderno_movimientos
        (kiosco_id, contacto_id, tipo, monto, descripcion, venta_id, usuario_id)
      values
        (p_kiosco_id, p_cliente_id, 'cargo', v_total,
         'Venta #' || v_numero, v_venta.id, v_uid);
    end if;
  end if;

  if v_idem_key is not null then
    insert into public.operaciones_idempotentes
      (kiosco_id, idempotency_key, operacion, respuesta)
    values
      (p_kiosco_id, v_idem_key, 'registrar_venta', to_jsonb(v_venta));
  end if;

  return v_venta;
end $$;

-- ---------------------------------------------------------------------------
-- 4. RPC: ajustar_stock (FOR UPDATE, impide stock negativo, kardex e idempotencia)
-- ---------------------------------------------------------------------------
drop function if exists public.ajustar_stock(uuid, integer, text);
drop function if exists public.ajustar_stock(uuid, integer, text, text, integer);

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

-- ---------------------------------------------------------------------------
-- 5. RPC: cerrar_caja (FOR UPDATE, TURNO_YA_CERRADO, totales server-side, idempotencia)
-- ---------------------------------------------------------------------------
drop function if exists public.cerrar_caja(uuid, numeric, text);
drop function if exists public.cerrar_caja(uuid, numeric, text, text);

create or replace function public.cerrar_caja(
  p_caja_id          uuid,
  p_efectivo_contado numeric,
  p_notas            text default null,
  p_idempotency_key  text default null
) returns public.cajas
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_idem_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_cached   record;
  v_caja     public.cajas;
  v_res      jsonb;
  v_esperado numeric(12,2);
  v_contado  numeric(12,2) := round(p_efectivo_contado, 2);
begin
  if v_uid is null then
    raise exception 'Tenés que iniciar sesión' using errcode = '28000';
  end if;

  select * into v_caja
    from public.cajas
   where id = p_caja_id
   for update;

  if not found or not public.es_miembro(v_caja.kiosco_id) then
    raise exception 'Caja no encontrada' using errcode = 'P0002';
  end if;

  -- Revisar idempotencia antes de rechazar por TURNO_YA_CERRADO para que un
  -- reintento con la misma idempotency_key obtenga el cierre original.
  if v_idem_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_caja.kiosco_id::text || ':idem:' || v_idem_key, 991));

    select operacion, respuesta into v_cached
      from public.operaciones_idempotentes
     where kiosco_id = v_caja.kiosco_id
       and idempotency_key = v_idem_key;

    if found then
      if v_cached.operacion <> 'cerrar_caja' then
        raise exception 'La clave de idempotencia ya fue usada para otra operación' using errcode = '22023';
      end if;
      return jsonb_populate_record(null::public.cajas, v_cached.respuesta);
    end if;
  end if;

  if v_caja.estado <> 'abierta' then
    raise exception 'TURNO_YA_CERRADO: La caja ya está cerrada' using errcode = 'P0001';
  end if;

  if v_contado is null or v_contado < 0 then
    raise exception 'Indicá el efectivo contado' using errcode = '22023';
  end if;

  v_res      := public.resumen_caja(p_caja_id);
  v_esperado := (v_res ->> 'efectivo_esperado')::numeric;

  update public.cajas
     set estado = 'cerrada',
         fecha_cierre = now(),
         efectivo_esperado = v_esperado,
         efectivo_contado = v_contado,
         diferencia = v_contado - v_esperado,
         resumen = v_res,
         notas_cierre = nullif(btrim(p_notas), ''),
         cerrada_por = v_uid
   where id = p_caja_id
  returning * into v_caja;

  if v_idem_key is not null then
    insert into public.operaciones_idempotentes
      (kiosco_id, idempotency_key, operacion, respuesta)
    values
      (v_caja.kiosco_id, v_idem_key, 'cerrar_caja', to_jsonb(v_caja));
  end if;

  return v_caja;
end $$;

-- ---------------------------------------------------------------------------
-- 6. RPC: anular_venta (baja lógica auditada, restaura stock y saldo cuaderno)
-- ---------------------------------------------------------------------------
drop function if exists public.anular_venta(uuid, text);
drop function if exists public.anular_venta(uuid, text, text);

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

  -- Restauración atómica de stock bloqueando productos en orden ascendente de id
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

  -- Reversión del saldo en cuaderno si la venta había sido fiada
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

-- ---------------------------------------------------------------------------
-- 7. Privilegios de ejecución
-- ---------------------------------------------------------------------------
revoke all on function
  public.registrar_venta(uuid, jsonb, public.metodo_pago, numeric, numeric, text, uuid, text),
  public.ajustar_stock(uuid, integer, text, text, integer),
  public.cerrar_caja(uuid, numeric, text, text),
  public.anular_venta(uuid, text, text)
from public, anon;

grant execute on function
  public.registrar_venta(uuid, jsonb, public.metodo_pago, numeric, numeric, text, uuid, text),
  public.ajustar_stock(uuid, integer, text, text, integer),
  public.cerrar_caja(uuid, numeric, text, text),
  public.anular_venta(uuid, text, text)
to authenticated;
