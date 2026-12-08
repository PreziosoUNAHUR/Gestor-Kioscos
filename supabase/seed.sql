-- =============================================================================
--  Gestor Kioscos · Demo Seed (`npm run setup:demo` -> `npx supabase db reset`)
--
--  Crea un entorno realista listo para recorrer la app de punta a punta:
--    · 3 usuarios demo (contraseña para todos: Demo1234!):
--        - owner@demo.com   (owner en Kiosco El Sol)
--        - admin@demo.com   (admin en Kiosco El Sol, owner en Maxikiosco La Esquina)
--        - cajero@demo.com  (cajero en Kiosco El Sol)
--    · 2 kioscos independientes (aislamiento multi-tenant verificable en vivo)
--    · 44 productos realistas con códigos de barras EAN-13 en Kiosco El Sol
--      + 8 productos en Maxikiosco La Esquina
--    · 30 días de historial de ventas (~180 tickets + ~320 venta_items),
--      turnos cerrados y 1 turno abierto hoy con ventas del día y 1 gasto
--    · Cuentas de cuaderno (6 clientes con fiado + historial y 3 proveedores)
-- =============================================================================

do $$
declare
  v_owner_id   uuid := '11111111-1111-4111-8111-111111111101';
  v_admin_id   uuid := '11111111-1111-4111-8111-111111111102';
  v_cajero_id  uuid := '11111111-1111-4111-8111-111111111103';

  v_kiosco1_id uuid := '22222222-2222-4222-8222-222222222201';
  v_kiosco2_id uuid := '22222222-2222-4222-8222-222222222202';

  v_pass_hash  text := extensions.crypt('Demo1234!', extensions.gen_salt('bf'));
  v_instance   uuid := '00000000-0000-0000-0000-000000000000';

  v_caja_abierta_id uuid := '33333333-3333-4333-8333-333333333399';
  v_caja_hist_id    uuid;
  v_caja_k2_id      uuid := '33333333-3333-4333-8333-333333333398';

  v_prod_ids        uuid[];
  v_prod_names      text[];
  v_prod_barcodes   text[];
  v_prod_precios    numeric[];
  v_prod_costos     numeric[];
  v_prod_count      integer;

  v_cli1_id uuid := '44444444-4444-4444-8444-444444444401';
  v_cli2_id uuid := '44444444-4444-4444-8444-444444444402';
  v_cli3_id uuid := '44444444-4444-4444-8444-444444444403';
  v_cli4_id uuid := '44444444-4444-4444-8444-444444444404';
  v_cli5_id uuid := '44444444-4444-4444-8444-444444444405';
  v_cli6_id uuid := '44444444-4444-4444-8444-444444444406';

  v_day        integer;
  v_s          integer;
  v_sales_day  integer;
  v_venta_id   uuid;
  v_ticket_num bigint := 0;
  v_fecha      timestamptz;
  v_i1         integer;
  v_i2         integer;
  v_q1         integer;
  v_q2         integer;
  v_subtotal   numeric(12,2);
  v_descuento  numeric(12,2);
  v_total      numeric(12,2);
  v_metodo     public.metodo_pago;
  v_metodos    public.metodo_pago[] := array[
    'efectivo', 'efectivo', 'efectivo', 'debito', 'transferencia', 'qr', 'credito'
  ]::public.metodo_pago[];
  v_vendedor   uuid;
  v_es_fiado   boolean;
  v_cliente    uuid;
  v_estado     public.estado_venta;
begin
  -- -------------------------------------------------------------------------
  -- 1. Usuarios demo en auth.users + auth.identities
  -- -------------------------------------------------------------------------
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, recovery_sent_at, last_sign_in_at,
    raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token,
    email_change_token_current, reauthentication_token, phone_change, phone_change_token,
    is_sso_user, is_anonymous
  ) values
    (
      v_instance, v_owner_id, 'authenticated', 'authenticated', 'owner@demo.com', v_pass_hash,
      now(), null, now(),
      '{"provider":"email","providers":["email"]}'::jsonb, '{"nombre":"Martín Dueño"}'::jsonb,
      now() - interval '60 days', now(),
      '', '', '', '', '', '', '', '', false, false
    ),
    (
      v_instance, v_admin_id, 'authenticated', 'authenticated', 'admin@demo.com', v_pass_hash,
      now(), null, now(),
      '{"provider":"email","providers":["email"]}'::jsonb, '{"nombre":"Lucía Encargada"}'::jsonb,
      now() - interval '55 days', now(),
      '', '', '', '', '', '', '', '', false, false
    ),
    (
      v_instance, v_cajero_id, 'authenticated', 'authenticated', 'cajero@demo.com', v_pass_hash,
      now(), null, now(),
      '{"provider":"email","providers":["email"]}'::jsonb, '{"nombre":"Diego Cajero"}'::jsonb,
      now() - interval '45 days', now(),
      '', '', '', '', '', '', '', '', false, false
    )
  on conflict (id) do nothing;

  insert into auth.identities (
    id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
  ) values
    (
      gen_random_uuid(), v_owner_id, v_owner_id::text,
      jsonb_build_object('sub', v_owner_id::text, 'email', 'owner@demo.com', 'email_verified', true),
      'email', now(), now() - interval '60 days', now()
    ),
    (
      gen_random_uuid(), v_admin_id, v_admin_id::text,
      jsonb_build_object('sub', v_admin_id::text, 'email', 'admin@demo.com', 'email_verified', true),
      'email', now(), now() - interval '55 days', now()
    ),
    (
      gen_random_uuid(), v_cajero_id, v_cajero_id::text,
      jsonb_build_object('sub', v_cajero_id::text, 'email', 'cajero@demo.com', 'email_verified', true),
      'email', now(), now() - interval '45 days', now()
    )
  on conflict do nothing;

  -- -------------------------------------------------------------------------
  -- 2. Dos kioscos demo + membresías RBAC
  -- -------------------------------------------------------------------------
  insert into public.kioscos (id, nombre, moneda, zona_horaria, created_by, created_at)
  values
    (v_kiosco1_id, 'Kiosco El Sol', 'ARS', 'America/Argentina/Buenos_Aires', v_owner_id, now() - interval '60 days'),
    (v_kiosco2_id, 'Maxikiosco La Esquina', 'ARS', 'America/Argentina/Buenos_Aires', v_admin_id, now() - interval '40 days')
  on conflict (id) do nothing;

  insert into public.kiosco_miembros (kiosco_id, user_id, rol) values
    (v_kiosco1_id, v_owner_id, 'owner'),
    (v_kiosco1_id, v_admin_id, 'admin'),
    (v_kiosco1_id, v_cajero_id, 'cajero'),
    (v_kiosco2_id, v_admin_id, 'owner')
  on conflict (kiosco_id, user_id) do nothing;

  -- -------------------------------------------------------------------------
  -- 3. Catálogo realista: 44 productos en Kiosco El Sol + 8 en La Esquina
  -- -------------------------------------------------------------------------
  insert into public.productos
    (kiosco_id, codigo_barras, sku, nombre, categoria, precio_costo, precio_venta, stock, stock_minimo)
  values
    -- Bebidas (11)
    (v_kiosco1_id, '7790895000017', 'BEB-001', 'Coca-Cola Original 500 ml', 'Bebidas', 850, 1500, 36, 12),
    (v_kiosco1_id, '7790895000024', 'BEB-002', 'Coca-Cola Sin Azúcar 500 ml', 'Bebidas', 850, 1500, 24, 10),
    (v_kiosco1_id, '7790895000031', 'BEB-003', 'Sprite Lima Limón 500 ml', 'Bebidas', 820, 1450, 18, 10),
    (v_kiosco1_id, '7790895000048', 'BEB-004', 'Fanta Naranja 500 ml', 'Bebidas', 820, 1450, 15, 8),
    (v_kiosco1_id, '7790895000055', 'BEB-005', 'Coca-Cola 1.5 L', 'Bebidas', 1650, 2800, 14, 6),
    (v_kiosco1_id, '7791813420102', 'BEB-006', 'Agua Mineral Villavicencio 500 ml', 'Bebidas', 420, 900, 40, 15),
    (v_kiosco1_id, '7791813420119', 'BEB-007', 'Agua Saborizada Levité Pomelo 500 ml', 'Bebidas', 650, 1250, 20, 8),
    (v_kiosco1_id, '7792798001014', 'BEB-008', 'Cerveza Quilmes Lata 473 ml', 'Bebidas', 1100, 1950, 22, 12),
    (v_kiosco1_id, '7792798001021', 'BEB-009', 'Speed Unlimited 250 ml', 'Bebidas', 950, 1800, 5, 10),
    (v_kiosco1_id, '7790895000109', 'BEB-010', 'Powerade Mountain Blast 500 ml', 'Bebidas', 980, 1750, 12, 6),
    (v_kiosco1_id, '7790580001012', 'BEB-011', 'Jugo Cepita Naranja 200 ml', 'Bebidas', 460, 850, 0, 8),

    -- Golosinas (11)
    (v_kiosco1_id, '7790580123451', 'GOL-001', 'Alfajor Guaymallén Chocolate', 'Golosinas', 320, 650, 48, 15),
    (v_kiosco1_id, '7790580123468', 'GOL-002', 'Alfajor Guaymallén Dulce de Leche', 'Golosinas', 320, 650, 42, 15),
    (v_kiosco1_id, '7790580123475', 'GOL-003', 'Alfajor Jorgito Triple Chocolate', 'Golosinas', 780, 1400, 20, 10),
    (v_kiosco1_id, '7790580123482', 'GOL-004', 'Alfajor Milka Mousse Triple', 'Golosinas', 950, 1650, 16, 8),
    (v_kiosco1_id, '7790580123499', 'GOL-005', 'Bon o Bon Clásico', 'Golosinas', 290, 550, 60, 20),
    (v_kiosco1_id, '7790580123505', 'GOL-006', 'Chocolate Block 38 g', 'Golosinas', 720, 1300, 18, 8),
    (v_kiosco1_id, '7790580123512', 'GOL-007', 'Chicles Beldent Menta', 'Golosinas', 450, 900, 30, 12),
    (v_kiosco1_id, '7790580123529', 'GOL-008', 'Pastillas Halls Mentol', 'Golosinas', 420, 850, 4, 10),
    (v_kiosco1_id, '7790580123536', 'GOL-009', 'Turrón Arcor Maní 25 g', 'Golosinas', 190, 400, 55, 20),
    (v_kiosco1_id, '7790580123543', 'GOL-010', 'Caramelos Sugus Confite 50 g', 'Golosinas', 510, 950, 14, 8),
    (v_kiosco1_id, '7790580123550', 'GOL-011', 'Gomitas Mogul Ositos 50 g', 'Golosinas', 480, 900, 19, 8),

    -- Snacks (6)
    (v_kiosco1_id, '7790310980015', 'SNK-001', 'Papas Lays Clásicas 85 g', 'Snacks', 1150, 2100, 16, 8),
    (v_kiosco1_id, '7790310980022', 'SNK-002', 'Doritos Queso 85 g', 'Snacks', 1200, 2200, 12, 8),
    (v_kiosco1_id, '7790310980039', 'SNK-003', 'Cheetos Queso 75 g', 'Snacks', 1100, 1950, 10, 6),
    (v_kiosco1_id, '7790310980046', 'SNK-004', 'Palitos Salados Krachitos 100 g', 'Snacks', 620, 1200, 22, 8),
    (v_kiosco1_id, '7790310980053', 'SNK-005', 'Maní Salado Pehuamar 100 g', 'Snacks', 590, 1150, 3, 8),
    (v_kiosco1_id, '7790310980060', 'SNK-006', '3D Mega Queso 85 g', 'Snacks', 1120, 2050, 14, 6),

    -- Galletitas (6)
    (v_kiosco1_id, '7790040111011', 'GAL-001', 'Galletitas Oreo 118 g', 'Galletitas', 920, 1650, 18, 8),
    (v_kiosco1_id, '7790040111028', 'GAL-002', 'Don Satur Bizcochos Grasa 200 g', 'Galletitas', 680, 1250, 26, 10),
    (v_kiosco1_id, '7790040111035', 'GAL-003', 'Don Satur Agridulces 200 g', 'Galletitas', 680, 1250, 21, 10),
    (v_kiosco1_id, '7790040111042', 'GAL-004', 'Pepitos Chips Chocolate 119 g', 'Galletitas', 890, 1600, 15, 6),
    (v_kiosco1_id, '7790040111059', 'GAL-005', 'Chocolinas Original 170 g', 'Galletitas', 980, 1750, 11, 6),
    (v_kiosco1_id, '7790040111066', 'GAL-006', 'Criollitas Pack x3 300 g', 'Galletitas', 1050, 1850, 0, 6),

    -- Cigarrillos (4)
    (v_kiosco1_id, '7794000100011', 'CIG-001', 'Marlboro Box 20', 'Cigarrillos', 2850, 3600, 28, 10),
    (v_kiosco1_id, '7794000100028', 'CIG-002', 'Philip Morris Box 20', 'Cigarrillos', 2550, 3200, 24, 10),
    (v_kiosco1_id, '7794000100035', 'CIG-003', 'Lucky Strike Convertibles 20', 'Cigarrillos', 2600, 3300, 16, 8),
    (v_kiosco1_id, '7794000100042', 'CIG-004', 'Encendedor BIC Grande', 'Cigarrillos', 780, 1450, 32, 10),

    -- Almacén y Otros (6)
    (v_kiosco1_id, '7790070412016', 'ALM-001', 'Yerba Playadito 500 g', 'Almacén', 1850, 2900, 14, 6),
    (v_kiosco1_id, '7790070412023', 'ALM-002', 'Azúcar Ledesma 1 kg', 'Almacén', 980, 1600, 12, 5),
    (v_kiosco1_id, '7790070412030', 'ALM-003', 'Leche La Serenísima Entera 1 L', 'Almacén', 1250, 1950, 9, 6),
    (v_kiosco1_id, '7790070412047', 'ALM-004', 'Café Instantáneo Dolca 50 g', 'Almacén', 1900, 3100, 7, 4),
    (v_kiosco1_id, '7790070412054', 'ALM-005', 'Pañuelos Elite Pocket x6', 'Otros', 620, 1200, 25, 8),
    (v_kiosco1_id, '7790070412061', 'ALM-006', 'Pilas Duracell AA x2', 'Otros', 1450, 2600, 10, 4);

  -- Productos del segundo kiosco (Maxikiosco La Esquina)
  insert into public.productos
    (kiosco_id, codigo_barras, sku, nombre, categoria, precio_costo, precio_venta, stock, stock_minimo)
  values
    (v_kiosco2_id, '7790895000017', 'ESQ-001', 'Coca-Cola 500 ml', 'Bebidas', 860, 1550, 20, 8),
    (v_kiosco2_id, '7791813420102', 'ESQ-002', 'Agua Mineral 500 ml', 'Bebidas', 430, 950, 25, 10),
    (v_kiosco2_id, '7790580123451', 'ESQ-003', 'Alfajor Guaymallén Chocolate', 'Golosinas', 330, 700, 30, 12),
    (v_kiosco2_id, '7790580123475', 'ESQ-004', 'Alfajor Jorgito Triple', 'Golosinas', 790, 1450, 15, 8),
    (v_kiosco2_id, '7790310980015', 'ESQ-005', 'Papas Lays 85 g', 'Snacks', 1180, 2150, 12, 6),
    (v_kiosco2_id, '7790040111028', 'ESQ-006', 'Don Satur Grasa 200 g', 'Galletitas', 700, 1300, 18, 6),
    (v_kiosco2_id, '7794000100011', 'ESQ-007', 'Marlboro Box 20', 'Cigarrillos', 2850, 3650, 14, 6),
    (v_kiosco2_id, '7790070412016', 'ESQ-008', 'Yerba Playadito 500 g', 'Almacén', 1880, 2950, 10, 4);

  -- -------------------------------------------------------------------------
  -- 4. Cuaderno: 6 clientes (cuentas de fiado) + 3 proveedores
  -- -------------------------------------------------------------------------
  insert into public.cuaderno_contactos (id, kiosco_id, tipo, nombre, telefono, saldo_fiado, notas)
  values
    (v_cli1_id, v_kiosco1_id, 'cliente', 'Juan Pérez (Taller de la esquina)', '11 4521 8832', 4850.00, 'Paga los viernes al mediodía'),
    (v_cli2_id, v_kiosco1_id, 'cliente', 'María Gómez (Depto 3B)', '11 6204 1190', 2350.00, 'Suele llevar yerba y galletitas'),
    (v_cli3_id, v_kiosco1_id, 'cliente', 'Carlos Rodríguez (Remisero)', '11 5389 4412', 7200.00, 'Turno noche'),
    (v_cli4_id, v_kiosco1_id, 'cliente', 'Laura Fernández (Peluquería)', '11 3910 7721', 0.00, 'Cuenta al día'),
    (v_cli5_id, v_kiosco1_id, 'cliente', 'Sergio Morales (Portería)', '11 5102 6640', 1900.00, 'Edificio de enfrente'),
    (v_cli6_id, v_kiosco1_id, 'cliente', 'Ana Paula Silva', '11 4820 3319', -500.00, 'Dejó saldo a favor'),
    (gen_random_uuid(), v_kiosco1_id, 'proveedor', 'Distribuidora del Sur (Bebidas)', '11 4400 1122', 0, 'Entrega martes y viernes 8:00 hs'),
    (gen_random_uuid(), v_kiosco1_id, 'proveedor', 'Mayorista Golosinas Norte', '11 4950 8877', 0, 'Pedido mínimo $80.000'),
    (gen_random_uuid(), v_kiosco1_id, 'proveedor', 'Tabacalera Express', '11 5511 9090', 0, 'Pago contado o transferencia');

  insert into public.cuaderno_movimientos (kiosco_id, contacto_id, tipo, monto, descripcion, usuario_id, created_at)
  values
    (v_kiosco1_id, v_cli1_id, 'cargo', 6850.00, 'Compras varias de la semana', v_cajero_id, now() - interval '6 days'),
    (v_kiosco1_id, v_cli1_id, 'pago',  2000.00, 'Pago parcial en efectivo', v_owner_id, now() - interval '2 days'),
    (v_kiosco1_id, v_cli2_id, 'cargo', 2350.00, 'Yerba y bizcochos', v_cajero_id, now() - interval '3 days'),
    (v_kiosco1_id, v_cli3_id, 'cargo', 7200.00, 'Cigarrillos y café', v_admin_id, now() - interval '4 days'),
    (v_kiosco1_id, v_cli4_id, 'cargo', 3100.00, 'Gaseosas y snacks', v_cajero_id, now() - interval '8 days'),
    (v_kiosco1_id, v_cli4_id, 'pago',  3100.00, 'Cancelación total', v_owner_id, now() - interval '5 days'),
    (v_kiosco1_id, v_cli5_id, 'cargo', 1900.00, 'Fiado diario', v_cajero_id, now() - interval '1 day'),
    (v_kiosco1_id, v_cli6_id, 'pago',   500.00, 'Vuelto dejado a favor', v_cajero_id, now() - interval '2 days');

  -- -------------------------------------------------------------------------
  -- 5. Historial de 30 días de turnos cerrados y ventas en Kiosco El Sol
  -- -------------------------------------------------------------------------
  select array_agg(id order by sku),
         array_agg(nombre order by sku),
         array_agg(codigo_barras order by sku),
         array_agg(precio_venta order by sku),
         array_agg(precio_costo order by sku)
    into v_prod_ids, v_prod_names, v_prod_barcodes, v_prod_precios, v_prod_costos
    from public.productos
   where kiosco_id = v_kiosco1_id
     and stock > 0;

  v_prod_count := array_length(v_prod_ids, 1);

  -- 29 días históricos con 1 turno cerrado por día (5 a 7 ventas por día)
  for v_day in reverse 29..1 loop
    v_caja_hist_id := gen_random_uuid();
    insert into public.cajas (
      id, kiosco_id, estado, fecha_apertura, fecha_cierre,
      monto_inicial, efectivo_esperado, efectivo_contado, diferencia,
      notas_cierre, abierta_por, cerrada_por, created_at
    ) values (
      v_caja_hist_id,
      v_kiosco1_id,
      'cerrada',
      date_trunc('day', now() - make_interval(days => v_day)) + interval '8 hours',
      date_trunc('day', now() - make_interval(days => v_day)) + interval '21 hours',
      15000.00,
      28000.00,
      28000.00,
      0.00,
      'Cierre normal del día',
      v_owner_id,
      case when v_day % 2 = 0 then v_admin_id else v_cajero_id end,
      date_trunc('day', now() - make_interval(days => v_day)) + interval '8 hours'
    );

    v_sales_day := 5 + (v_day % 3); -- 5..7 ventas por día (~175 ventas en 29 días)

    for v_s in 1..v_sales_day loop
      v_ticket_num := v_ticket_num + 1;
      v_venta_id := gen_random_uuid();
      v_fecha := date_trunc('day', now() - make_interval(days => v_day))
                 + make_interval(hours => 9 + ((v_s * 2) % 12), mins => (v_day * 7 + v_s * 11) % 60);

      v_i1 := 1 + ((v_day * 5 + v_s * 3) % v_prod_count);
      v_i2 := 1 + ((v_day * 3 + v_s * 7 + 4) % v_prod_count);
      v_q1 := 1 + (v_s % 3);
      v_q2 := case when v_s % 2 = 0 and v_i2 <> v_i1 then 1 else 0 end;

      v_subtotal := round(v_prod_precios[v_i1] * v_q1 + case when v_q2 > 0 then v_prod_precios[v_i2] * v_q2 else 0 end, 2);
      v_descuento := case when v_ticket_num % 12 = 0 then least(200, v_subtotal) else 0 end;
      v_total := v_subtotal - v_descuento;

      v_es_fiado := (v_ticket_num % 19 = 0);
      v_cliente := case
        when v_es_fiado and v_day % 2 = 0 then v_cli1_id
        when v_es_fiado then v_cli2_id
        else null
      end;
      v_metodo := case
        when v_es_fiado then 'otro'::public.metodo_pago
        else v_metodos[1 + (v_ticket_num % array_length(v_metodos, 1))]
      end;
      v_vendedor := case
        when v_s % 3 = 0 then v_owner_id
        when v_s % 3 = 1 then v_cajero_id
        else v_admin_id
      end;
      v_estado := case when v_ticket_num in (25, 88, 140) then 'anulada'::public.estado_venta else 'completada'::public.estado_venta end;

      insert into public.ventas (
        id, kiosco_id, caja_id, numero, fecha, subtotal, descuento, total,
        metodo_pago, monto_recibido, vuelto, estado,
        anulada_at, anulada_por, motivo_anulacion,
        usuario_id, cliente_id, es_fiado, created_at
      ) values (
        v_venta_id, v_kiosco1_id, v_caja_hist_id, v_ticket_num, v_fecha,
        v_subtotal, v_descuento, v_total,
        v_metodo,
        case when v_metodo = 'efectivo' then ceil(v_total / 1000.0) * 1000 else null end,
        case when v_metodo = 'efectivo' then (ceil(v_total / 1000.0) * 1000) - v_total else null end,
        v_estado,
        case when v_estado = 'anulada' then v_fecha + interval '5 minutes' else null end,
        case when v_estado = 'anulada' then v_owner_id else null end,
        case when v_estado = 'anulada' then 'Error de carga en mostrador' else null end,
        v_vendedor, v_cliente, v_es_fiado, v_fecha
      );

      insert into public.venta_items
        (venta_id, kiosco_id, producto_id, nombre, codigo_barras, cantidad, precio_unitario, costo_unitario)
      values
        (v_venta_id, v_kiosco1_id, v_prod_ids[v_i1], v_prod_names[v_i1], v_prod_barcodes[v_i1],
         v_q1, v_prod_precios[v_i1], v_prod_costos[v_i1]);

      if v_q2 > 0 then
        insert into public.venta_items
          (venta_id, kiosco_id, producto_id, nombre, codigo_barras, cantidad, precio_unitario, costo_unitario)
        values
          (v_venta_id, v_kiosco1_id, v_prod_ids[v_i2], v_prod_names[v_i2], v_prod_barcodes[v_i2],
           v_q2, v_prod_precios[v_i2], v_prod_costos[v_i2]);
      end if;
    end loop;
  end loop;

  -- -------------------------------------------------------------------------
  -- 6. Turno ABIERTO hoy en Kiosco El Sol + ventas del día + 1 gasto
  -- -------------------------------------------------------------------------
  insert into public.cajas (
    id, kiosco_id, estado, fecha_apertura, monto_inicial, abierta_por, created_at
  ) values (
    v_caja_abierta_id,
    v_kiosco1_id,
    'abierta',
    now() - interval '3 hours',
    15000.00,
    v_cajero_id,
    now() - interval '3 hours'
  );

  for v_s in 1..6 loop
    v_ticket_num := v_ticket_num + 1;
    v_venta_id := gen_random_uuid();
    v_fecha := now() - make_interval(mins => (7 - v_s) * 22);
    v_i1 := 1 + ((v_s * 4) % v_prod_count);
    v_i2 := 1 + ((v_s * 9 + 2) % v_prod_count);
    v_q1 := 1 + (v_s % 2);
    v_q2 := case when v_i2 <> v_i1 then 1 else 0 end;

    v_subtotal := round(v_prod_precios[v_i1] * v_q1 + case when v_q2 > 0 then v_prod_precios[v_i2] * v_q2 else 0 end, 2);
    v_total := v_subtotal;
    v_metodo := v_metodos[1 + (v_s % array_length(v_metodos, 1))];

    insert into public.ventas (
      id, kiosco_id, caja_id, numero, fecha, subtotal, descuento, total,
      metodo_pago, monto_recibido, vuelto, estado, usuario_id, created_at
    ) values (
      v_venta_id, v_kiosco1_id, v_caja_abierta_id, v_ticket_num, v_fecha,
      v_subtotal, 0, v_total, v_metodo,
      case when v_metodo = 'efectivo' then ceil(v_total / 1000.0) * 1000 else null end,
      case when v_metodo = 'efectivo' then (ceil(v_total / 1000.0) * 1000) - v_total else null end,
      'completada',
      case when v_s % 2 = 0 then v_cajero_id else v_owner_id end,
      v_fecha
    );

    insert into public.venta_items
      (venta_id, kiosco_id, producto_id, nombre, codigo_barras, cantidad, precio_unitario, costo_unitario)
    values
      (v_venta_id, v_kiosco1_id, v_prod_ids[v_i1], v_prod_names[v_i1], v_prod_barcodes[v_i1],
       v_q1, v_prod_precios[v_i1], v_prod_costos[v_i1]);

    if v_q2 > 0 then
      insert into public.venta_items
        (venta_id, kiosco_id, producto_id, nombre, codigo_barras, cantidad, precio_unitario, costo_unitario)
      values
        (v_venta_id, v_kiosco1_id, v_prod_ids[v_i2], v_prod_names[v_i2], v_prod_barcodes[v_i2],
         v_q2, v_prod_precios[v_i2], v_prod_costos[v_i2]);
    end if;
  end loop;

  insert into public.gastos (kiosco_id, caja_id, categoria, concepto, monto, metodo_pago, usuario_id)
  values (v_kiosco1_id, v_caja_abierta_id, 'insumos', 'Bolsas camiseta x200', 2400.00, 'efectivo', v_cajero_id);

  -- Ajuste negativo de ejemplo para la tarjeta de pérdidas/mermas en Estadísticas
  insert into public.movimientos_stock
    (kiosco_id, producto_id, tipo, cantidad, stock_resultante, motivo, usuario_id, created_at)
  values
    (v_kiosco1_id, v_prod_ids[1], 'ajuste', -2, 34, 'Latas abolladas en recepción', v_admin_id, now() - interval '3 days');

  -- Sincronizar secuencia de tickets de Kiosco El Sol
  insert into public.kiosco_secuencias (kiosco_id, ultimo_ticket)
  values (v_kiosco1_id, v_ticket_num)
  on conflict (kiosco_id) do update
    set ultimo_ticket = excluded.ultimo_ticket;

  -- Turno abierto en Maxikiosco La Esquina (Kiosco 2)
  insert into public.cajas (
    id, kiosco_id, estado, fecha_apertura, monto_inicial, abierta_por
  ) values (
    v_caja_k2_id, v_kiosco2_id, 'abierta', now() - interval '2 hours', 10000.00, v_admin_id
  );
end $$;
