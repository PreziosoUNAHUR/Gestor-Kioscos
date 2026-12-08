# Gestor Kioscos — Caso de Estudio de Ingeniería

Sistema **POS multi-tenant** universal (Web, Android e iOS) construido con **Expo SDK 58 + React Native + TypeScript + Supabase (PostgreSQL 17, RLS, Realtime)**, diseñado con garantías reales de concurrencia, idempotencia, aislamiento entre comercios y analítica agregada en servidor.

---

## 1. Problema comercial que resuelve

Los kioscos y comercios de cercanía operan con márgenes ajustados, alta rotación de artículos, varios turnos diarios y dispositivos heterogéneos (una PC en mostrador y celulares de apoyo). En la práctica enfrentan cinco problemas críticos que el software informal (planillas o cuadernos en papel) no resuelve:

- **Descalce de stock y ventas simultáneas**: dos dispositivos cobrando el mismo producto con pocas unidades generan sobreventa o quiebres silenciosos sin trazabilidad.
- **Errores de red y cobros duplicados**: ante microcortes de Wi-Fi/4G, un cajero toca "Cobrar" o "Cerrar caja" dos veces y duplica tickets o descuentos de inventario.
- **Falta de control de roles**: cualquier empleado con acceso a la caja puede alterar precios de venta, borrar tickets o modificar saldos de fiado sin dejar auditoría.
- **Cierres de turno opacos**: calcular el efectivo esperado mezclando ventas en efectivo, medios digitales, ventas fiadas, compras y gastos suele derivar en diferencias difíciles de auditar.
- **Analítica lenta o inexistente**: descargar miles de tickets al celular para calcular rentabilidad, horas pico, productos fríos y predicción de agotamiento vuelve inutilizable la app.

**Gestor Kioscos** resuelve estos problemas moviendo las reglas críticas (precios, stock, secuencias, arqueos, fiados, seguridad y estadísticas) al motor transaccional de **PostgreSQL**, manteniendo una interfaz unificada para PC y móvil con escáner de códigos de barras remoto vía Supabase Realtime.

---

## 2. Usuarios y permisos (RBAC)

Cada usuario autenticado (`auth.users`) pertenece a uno o más kioscos mediante `kiosco_miembros` con un rol explícito (`owner`, `admin`, `cajero`). Los permisos se aplican en PostgreSQL (políticas RLS + privilegios por columna + validaciones internas en RPCs), nunca sólo en el frontend.

| Recurso / Operación | `owner` | `admin` | `cajero` | `anon` | Mecanismo de control |
| --- | :---: | :---: | :---: | :---: | --- |
| Ver datos del kiosco (`kioscos`) | Sí | Sí | Sí | No | RLS `SELECT` (`mis_kioscos`) |
| Editar configuración del kiosco | Sí | Sí | No | No | RLS `UPDATE` (`mis_kioscos_admin`) |
| Gestionar equipo (`kiosco_miembros`) | Sí | No | No | No | RLS `INSERT/UPDATE/DELETE` (`mis_kioscos_owner`) |
| Consultar catálogo (`productos`) | Sí | Sí | Sí | No | RLS `SELECT` (`mis_kioscos`) |
| Crear / editar precios / baja lógica de productos | Sí | Sí | No | No | RLS `INSERT/UPDATE/DELETE` (`mis_kioscos_admin`) |
| Modificar `productos.stock` por `UPDATE` directo | No | No | No | No | `GRANT UPDATE` por columna excluye `stock` |
| Ajustar stock manualmente (`ajustar_stock`) | Sí | Sí | No | No | RPC `SECURITY DEFINER` + `es_admin()` |
| Registrar compras (`registrar_compra`) | Sí | Sí | No | No | RPC `SECURITY DEFINER` + `es_admin()` |
| Abrir y cerrar turnos (`abrir_caja`, `cerrar_caja`) | Sí | Sí | Sí | No | RPC `SECURITY DEFINER` + `es_miembro()` |
| Registrar ventas (`registrar_venta`) | Sí | Sí | Sí | No | RPC atómica con precios 100% server-side |
| `INSERT/UPDATE/DELETE` directo en tablas económicas | No | No | No | No | Sin `GRANT` ni políticas de escritura |
| Anular ventas (`anular_venta`) | Sí | Sí | No | No | RPC `SECURITY DEFINER` + `es_admin()` |
| Operar contactos del cuaderno (`cuaderno_contactos`) | Sí | Sí | Sí | No | RLS `mis_kioscos`, `saldo_fiado` protegido |
| Registrar cargos/pagos de fiado (`registrar_movimiento_cuaderno`) | Sí | Sí | Sí | No | RPC `SECURITY DEFINER` + `es_miembro()` |
| Consultar estadísticas (`estadisticas_negocio`, `resumen_ventas`) | Sí | Sí | Sí | No | RPC `SECURITY DEFINER` + `es_miembro()` |
| Vincular y usar escáner remoto (`scanner_sesiones` + Realtime) | Sí | Sí | Sí | No | RPCs + política sobre `realtime.messages` |

Ver auditoría completa en [docs/SECURITY_AUDIT.md](docs/SECURITY_AUDIT.md).

---

## 3. Arquitectura general

```mermaid
flowchart LR
  subgraph Clientes["Clientes Universales (Expo SDK 58 + React Native + TypeScript)"]
    Web["PC / Navegador (Expo Web)"]
    Mobile["Celular (Android / iOS + Cámara)"]
  end

  subgraph Frontend["Capa de Aplicación"]
    Stores["Zustand Stores (auth, kiosco, catalog, cart, caja, cuaderno, pairing)"]
    Services["Servicios Transaccionales (idempotency_key UUID v4 + logger JSON + mapeo seguro de errores)"]
  end

  subgraph Supabase["Supabase Platform"]
    Auth["Supabase Auth (JWT + PKCE)"]
    PostgREST["PostgREST API"]
    Realtime["Supabase Realtime (Broadcast privado + Postgres Changes)"]
  end

  subgraph Postgres["PostgreSQL 17"]
    RLS["FORCE ROW LEVEL SECURITY + RBAC (15 tablas)"]
    RPCs["RPCs Atómicas SECURITY DEFINER (FOR UPDATE, secuencias, idempotencia)"]
    Stats["Motor Analítico (estadisticas_negocio + índices covering)"]
  end

  Web --> Stores
  Mobile --> Stores
  Stores --> Services
  Services --> Auth
  Services --> PostgREST
  Web <-->|"Canal privado kiosco:uuid:scanner:CODE"| Realtime
  Mobile <-->|"Escáner remoto + sync stock/caja"| Realtime
  Auth --> PostgREST
  PostgREST --> RLS
  PostgREST --> RPCs
  PostgREST --> Stats
  Realtime --> RLS
```

---

## 4. Modelo entidad-relación

El esquema real en `public` se compone de **15 tablas** relacionadas con aislamiento estricto por `kiosco_id`:

```mermaid
erDiagram
  kioscos ||--o{ kiosco_miembros : "tiene"
  kioscos ||--|| kiosco_secuencias : "numera tickets"
  kioscos ||--o{ operaciones_idempotentes : "cachea respuestas"
  kioscos ||--o{ productos : "administra"
  kioscos ||--o{ cajas : "abre turnos"
  kioscos ||--o{ ventas : "registra"
  kioscos ||--o{ compras : "ingresa"
  kioscos ||--o{ gastos : "imputa"
  kioscos ||--o{ cuaderno_contactos : "agenda"
  kioscos ||--o{ scanner_sesiones : "vincula"

  cajas ||--o{ ventas : "agrupa"
  cajas ||--o{ compras : "vincula"
  cajas ||--o{ gastos : "vincula"

  ventas ||--|{ venta_items : "detalla"
  productos ||--o{ venta_items : "referencia"
  productos ||--o{ movimientos_stock : "kardex"

  compras ||--|{ compra_items : "detalla"
  productos ||--o{ compra_items : "repone"

  cuaderno_contactos ||--o{ ventas : "fiado a"
  cuaderno_contactos ||--o{ cuaderno_movimientos : "movimientos"
  ventas ||--o{ cuaderno_movimientos : "origina"

  kioscos {
    uuid id PK
    text nombre
    text moneda
    text zona_horaria
  }
  kiosco_miembros {
    uuid kiosco_id PK,FK
    uuid user_id PK
    rol_miembro rol
  }
  kiosco_secuencias {
    uuid kiosco_id PK,FK
    bigint ultimo_ticket
  }
  operaciones_idempotentes {
    uuid kiosco_id PK,FK
    text idempotency_key PK
    text operacion
    jsonb respuesta
  }
  productos {
    uuid id PK
    uuid kiosco_id FK
    text codigo_barras
    text nombre
    numeric precio_costo
    numeric precio_venta
    int stock
    int stock_minimo
    bool activo
  }
  cajas {
    uuid id PK
    uuid kiosco_id FK
    estado_caja estado
    numeric monto_inicial
    numeric efectivo_esperado
    numeric efectivo_contado
    numeric diferencia
  }
  ventas {
    uuid id PK
    uuid kiosco_id FK
    uuid caja_id FK
    bigint numero
    numeric subtotal
    numeric descuento
    numeric total
    estado_venta estado
    uuid cliente_id FK
    bool es_fiado
  }
  venta_items {
    uuid id PK
    uuid venta_id FK
    uuid producto_id FK
    int cantidad
    numeric precio_unitario
    numeric costo_unitario
    numeric subtotal
  }
  movimientos_stock {
    uuid id PK
    uuid kiosco_id FK
    uuid producto_id FK
    tipo_mov_stock tipo
    int cantidad
    int stock_resultante
    uuid referencia_id
  }
  cuaderno_contactos {
    uuid id PK
    uuid kiosco_id FK
    text tipo
    text nombre
    numeric saldo_fiado
  }
  cuaderno_movimientos {
    uuid id PK
    uuid kiosco_id FK
    uuid contacto_id FK
    text tipo
    numeric monto
    uuid venta_id FK
  }
```

---

## 5. Diseño de las transacciones y concurrencia

Todas las mutaciones económicas se ejecutan como transacciones ACID dentro de RPCs de PostgreSQL (`supabase/migrations/20261208000000_integridad_concurrencia.sql`):

1. **Prevención de overselling y deadlocks (`FOR UPDATE ORDER BY id ASC`)**:
   - `registrar_venta` toma `FOR SHARE` sobre la caja abierta (impidiendo que un cierre concurrente cierre el turno en medio de un cobro) y luego bloquea todas las filas involucradas de `productos` en **orden ascendente determinístico de `producto_id`** usando `SELECT ... FOR UPDATE OF p`.
   - Si dos cajeros intentan vender al mismo tiempo la última unidad disponible, el segundo espera la liberación del lock, re-lee el stock actualizado (`0`) y falla con `STOCK_INSUFICIENTE`, garantizando la invariante `stock >= 0` (reforzada además por `CHECK (stock >= 0)` en tabla).
   - Al bloquear siempre en la misma jerarquía (`cajas` → `productos` ordenados por `id` → `cuaderno_contactos` → `kiosco_secuencias`), se eliminan los ciclos de espera (*deadlocks*) entre transacciones concurrentes.

2. **Numeración correlativa sin colisiones (`kiosco_secuencias`)**:
   - Cada kiosco mantiene su propio contador en `public.kiosco_secuencias`.
   - `registrar_venta` realiza un `INSERT ... ON CONFLICT (kiosco_id) DO UPDATE SET ultimo_ticket = ultimo_ticket + 1 RETURNING ultimo_ticket`, generando números de ticket estrictamente únicos y secuenciales incluso con múltiples ventas simultáneas.

3. **Idempotencia end-to-end (`operaciones_idempotentes` + UUID v4)**:
   - La capa de servicios en TypeScript (`src/lib/idempotency.ts`, `src/services/operaciones.ts`) genera una clave UUID v4 estable por acción del usuario (cobro, ajuste de stock, cierre de caja o anulación) y la conserva ante reintentos de red.
   - En PostgreSQL, la RPC adquiere un `pg_advisory_xact_lock` sobre `(kiosco_id, idempotency_key)` y consulta `operaciones_idempotentes` antes de mutar datos. Si un reintento llega en paralelo o después del commit, devuelve exactamente la misma respuesta cacheada sin volver a descontar stock ni duplicar tickets.

4. **Cierre de turno exclusivo y baja lógica auditada**:
   - `cerrar_caja` bloquea la fila de `cajas` con `FOR UPDATE`, valida idempotencia, rechaza cierres duplicados con `TURNO_YA_CERRADO` y calcula `efectivo_esperado` y `diferencia` exclusivamente desde el servidor (`resumen_caja`).
   - `anular_venta` nunca ejecuta `DELETE`: bloquea la venta con `FOR UPDATE`, guarda `anulada_por`, `anulada_at` y `motivo_anulacion`, restaura el stock bloqueando `productos` en orden ascendente, registra movimientos `'anulacion'` en `movimientos_stock` y revierte automáticamente `saldo_fiado` en `cuaderno_contactos` si la venta había sido fiada.

---

## 6. Decisiones de seguridad

- **`ENABLE` + `FORCE ROW LEVEL SECURITY` en las 15 tablas de `public`**: verificado directamente en `pg_class` (`relrowsecurity = true`, `relforcerowsecurity = true`).
- **Default-deny y privilegios mínimos**: se revocan todos los permisos de `PUBLIC`, `anon` y `authenticated` antes de otorgar únicamente lo necesario. El rol `anon` no puede leer ni ejecutar nada en `public`.
- **Bloqueo de mutaciones directas en tablas económicas**: `ventas`, `venta_items`, `movimientos_stock`, `cajas`, `compras`, `compra_items`, `cuaderno_movimientos` y `scanner_sesiones` son de sólo lectura por PostgREST; `operaciones_idempotentes` y `kiosco_secuencias` no tienen ningún `GRANT` para clientes.
- **Precios y totales 100% server-side**: `registrar_venta` descarta cualquier precio o subtotal enviado por el cliente y lee `precio_venta` y `precio_costo` directamente de `public.productos`.
- **Endurecimiento de todas las funciones `SECURITY DEFINER`**: las 29 funciones `SECURITY DEFINER` fijan `SET search_path = public, pg_temp`, validan `auth.uid()` y pertenencia/rol (`es_miembro`, `es_admin`) dentro del cuerpo, y tienen `REVOKE ALL FROM PUBLIC, anon`.
- **Mapeo seguro de errores y observabilidad**: `src/lib/errors.ts` traduce códigos PostgreSQL/PostgREST y prefijos de dominio a mensajes en español sin filtrar nunca nombres de tablas, constraints ni políticas RLS; `src/lib/logger.ts` emite logs estructurados en JSON con `correlationId`, `durationMs` y redacción automática de secretos.

Detalle completo en [docs/SECURITY_AUDIT.md](docs/SECURITY_AUDIT.md).

---

## 7. Estadísticas y rendimiento

La pantalla **Estadísticas** resuelve en una única RPC (`public.estadisticas_negocio`) los KPIs actuales, la comparación con el período anterior, series temporales, mapa de calor, horas pico, días fuertes, rankings, rentabilidad, combos frecuentes, vendedores, alertas de stock, predicción de agotamiento y recomendaciones de compra.

### Optimización medida sobre 5.000 ventas (~7.500 ítems)

Durante el benchmark automatizado (`tests/integration/rendimiento_rpc.test.ts`), se detectaron y resolvieron dos cuellos de botella críticos en `20261208000200_rendimiento_estadisticas.sql`:
1. **Ambigüedad SQL y re-escaneo global**: la consulta original agrupaba todos los `venta_items` históricos del kiosco dos veces y contenía una ambigüedad de columna (`total`) en el CTE `metodos`.
2. **Self-join cuadrático O(N²) en combos (`pares`)**: el self-join sobre un CTE materializado sin índice provocaba timeouts de `> 8.000 ms`. Se reemplazó por un join indexado sobre `public.venta_items` respaldado por índices compuestos *covering* (`INCLUDE`):
   - `ventas_kiosco_fecha_estado_cov_idx (kiosco_id, fecha desc, estado) INCLUDE (total, subtotal, descuento, metodo_pago, es_fiado, usuario_id)`
   - `venta_items_venta_prod_cov_idx (venta_id, producto_id) INCLUDE (cantidad, subtotal, costo_unitario, nombre)`

### Resultados reales medidos (PostgreSQL 17 local, 5 corridas tras warmup)

| Escenario (5.000 ventas, ventana 30 días + comparación 30 días) | Mínimo | Mediana | Promedio | Máximo | Objetivo SLA |
| --- | :---: | :---: | :---: | :---: | :---: |
| Antes de optimización e índices covering | > 8.000 ms | Timeout (`57014`) | Timeout | Timeout | < 300 ms |
| **Después de optimización (`20261208000200`)** | **69.9 ms** | **72.4 ms** | **72.1 ms** | **73.6 ms** | **< 300 ms (Cumplido)** |

---

## 8. Imágenes reales del sistema

> _Galería preparada para capturas reales de la aplicación en Web y Mobile._

| Punto de Venta (Caja POS) | Catálogo de Productos y Stock |
| :---: | :---: |
| ![Caja POS](docs/images/01-caja-pos.png) | ![Catálogo de Productos](docs/images/02-productos.png) |
| **Cuaderno de Fiados y Proveedores** | **Panel de Estadísticas (RPC Server-Side)** |
| ![Cuaderno de Fiados](docs/images/03-cuaderno.png) | ![Estadísticas](docs/images/04-estadisticas.png) |
| **Arqueo y Cierre de Turno** | **Escáner Remoto (QR + Realtime)** |
| ![Arqueo de Caja](docs/images/05-turno-caja.png) | ![Escáner Remoto](docs/images/06-escaner-remoto.png) |

---

## 9. Video demostrativo

> 🎬 **Demo end-to-end (5 min)**: [Ver video demostrativo en YouTube / Loom](https://example.com/gestor-kioscos-demo)
>
> _Recorrido sugerido: login como `owner@demo.com` → venta con descuento y vuelto → escáner remoto celular-PC → anulación y reversión de fiado → verificación RBAC con `cajero@demo.com` → dashboard de estadísticas._

---

## 10. Instrucciones para reproducirlo

### Requisitos previos
- **Node.js 20+** y **npm 10+**
- **Docker Desktop** (para correr Supabase local)

### Puesta en marcha local con datos demo (en 4 pasos)

```bash
# 1. Instalar dependencias
npm install

# 2. Levantar el stack local de Supabase (PostgreSQL 17, Auth, PostgREST, Realtime)
npx supabase start

# 3. Aplicar las 9 migraciones + cargar el entorno demo (supabase/seed.sql)
npm run setup:demo

# 4. Configurar .env apuntando a tu instancia local (o usar los valores impresos por `supabase start`)
# EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
# EXPO_PUBLIC_SUPABASE_ANON_KEY=<ANON_KEY_LOCAL>
npx expo start --web
```

### Credenciales demo (`supabase/seed.sql`)

Todos los usuarios demo están pre-confirmados en Supabase Auth con la contraseña **`Demo1234!`**:

| Email | Contraseña | Rol en *Kiosco El Sol* | Acceso a *Maxikiosco La Esquina* | Qué permite probar |
| --- | --- | --- | --- | --- |
| `owner@demo.com` | `Demo1234!` | `owner` | No (aislado por RLS) | Control total: equipo, catálogo, ajustes, anulaciones, ventas y estadísticas |
| `admin@demo.com` | `Demo1234!` | `admin` | `owner` | Gestión de catálogo/stock/anulaciones + cambio multi-kiosco |
| `cajero@demo.com` | `Demo1234!` | `cajero` | No (aislado por RLS) | Ventas, turnos y cuaderno; bloqueado en edición de precios, ajustes y anulaciones |

El seed incluye **2 kioscos**, **44+8 productos con códigos EAN-13**, **30 días de historial de ventas (181 tickets)**, **1 turno abierto hoy** con ventas y gastos, y **9 contactos de cuaderno** (6 clientes con saldos de fiado y 3 proveedores).

### Suites de verificación y comandos disponibles

```bash
npm run typecheck         # Verificación estricta de TypeScript (tsc --noEmit)
npm run lint              # Linter de Expo (expo lint)
npm run test:unit         # 54 tests unitarios (negocio, escáner, estadísticas, errores, logger)
npm run test:integration  # 10 tests contra Postgres local (concurrencia, RLS, benchmark 5.000 ventas)
npm run test:e2e          # Flujo E2E completo con Playwright sobre Expo Web + Supabase local
npm run test:all          # Ejecuta unit + integration + e2e secuencialmente
npm run export:web        # Export estático de producción en dist/
```

Para publicar en producción (Supabase Cloud, Hosting Web y builds nativos con EAS), consultá [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
