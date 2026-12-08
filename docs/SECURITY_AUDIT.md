# Auditoría de Seguridad y Control de Acceso (RBAC + RLS)

Este documento describe la postura de seguridad de **Gestor Kioscos** sobre PostgreSQL / Supabase tras el endurecimiento de RLS, RBAC y RPCs `SECURITY DEFINER`.

---

## 1. Modelo de Amenazas y Principios

1. **Aislamiento multi-tenant estricto**: un usuario perteneciente al Kiosco A nunca puede leer, modificar ni inferir filas del Kiosco B, incluso llamando directamente a PostgREST o a una RPC con el UUID ajeno.
2. **Defensa en profundidad**: la seguridad no depende del frontend. La `EXPO_PUBLIC_SUPABASE_ANON_KEY` es pública por diseño; la autorización real vive en PostgreSQL (RLS forzado, privilegios por tabla/columna y validaciones dentro de cada RPC).
3. **Integridad económica server-side**: el cliente nunca dicta precios unitarios, costos, subtotales, totales, números de ticket, saldos de fiado ni deltas de stock.
4. **Inmutabilidad y trazabilidad**: las ventas no se borran (`DELETE` bloqueado); las anulaciones se registran como baja lógica auditada (`anulada_por`, `anulada_at`, `motivo_anulacion`) con restauración atómica de stock y saldo de cuaderno.

---

## 2. Postura de Seguridad en PostgreSQL

### 2.1 Row Level Security (ENABLE + FORCE)
- **Todas** las tablas del esquema `public` (15 tablas) tienen `ENABLE ROW LEVEL SECURITY` y `FORCE ROW LEVEL SECURITY` activos.
- Antes de conceder permisos, se ejecuta `REVOKE ALL ON TABLE public.<tabla> FROM PUBLIC, anon, authenticated` en todas las tablas (principio de mínimo privilegio / *default-deny*).
- El rol `anon` no tiene acceso de lectura ni escritura a ninguna tabla ni RPC del esquema `public`.

### 2.2 Helpers `STABLE SECURITY DEFINER`
Para evaluar pertenencia y rol sin caer en recursión infinita de RLS sobre `kiosco_miembros`, se definieron helpers `STABLE SECURITY DEFINER` con `SET search_path = public, pg_temp`:
- `public.mis_kioscos()` — kioscos donde `auth.uid()` es miembro.
- `public.mis_kioscos_admin()` — kioscos donde `auth.uid()` es `owner` o `admin`.
- `public.mis_kioscos_owner()` — kioscos donde `auth.uid()` es `owner`.
- `public.es_miembro(p_kiosco_id)` — booleano de pertenencia.
- `public.es_admin(p_kiosco_id)` — booleano para `owner` o `admin`.
- `public.es_owner(p_kiosco_id)` — booleano para `owner`.
- `public.mi_rol_en_kiosco(p_kiosco_id)` — rol actual del usuario.
- `public.tiene_rol(p_kiosco_id, p_roles)` — validación flexible por arreglo de roles.

### 2.3 Protección contra manipulación directa de datos económicos
- **Tablas de sólo lectura desde el cliente** (sin `GRANT INSERT/UPDATE/DELETE` ni políticas de escritura):
  - `ventas`, `venta_items`, `movimientos_stock`, `cajas`, `compras`, `compra_items`, `cuaderno_movimientos`, `scanner_sesiones`.
- **Tablas 100% internas** (sin ningún `GRANT` a `authenticated` ni `anon`):
  - `operaciones_idempotentes`, `kiosco_secuencias`.
- **Privilegios por columna**:
  - En `productos`, `UPDATE` excluye la columna `stock` (sólo cambia mediante `registrar_venta`, `anular_venta`, `registrar_compra` o `ajustar_stock`).
  - En `cuaderno_contactos`, `INSERT` y `UPDATE` excluyen `saldo_fiado` (sólo cambia mediante `registrar_movimiento_cuaderno`, `registrar_venta` o `anular_venta`).

### 2.4 Endurecimiento de funciones `SECURITY DEFINER`
- Todas las funciones `SECURITY DEFINER` fijan explícitamente `SET search_path = public, pg_temp` para mitigar ataques de *search_path hijacking*.
- Todas las RPCs verifican `auth.uid()` y pertenencia/rol (`es_miembro`, `es_admin`) dentro del cuerpo de la función antes de tocar cualquier fila.
- Se revoca `EXECUTE` de `PUBLIC` y `anon` en todas las funciones; únicamente las RPCs expuestas se otorgan a `authenticated`.
- Las funciones internas y de triggers (`_aplicar_stock`, `_items_venta`, `tg_*`) tienen `REVOKE ALL ... FROM PUBLIC, anon, authenticated`.

### 2.5 Realtime (Escáner Remoto)
- Los canales de broadcast/presence son privados (`kiosco:<uuid>:scanner:<CODIGO>`).
- La política sobre `realtime.messages` exige que `puede_usar_canal_scanner(topic)` confirme simultáneamente pertenencia al kiosco y existencia de una sesión activa no vencida en `scanner_sesiones`.

---

## 3. Matriz de Permisos RBAC

| Recurso / Operación | `owner` | `admin` | `cajero` | `anon` | Mecanismo |
| --- | :---: | :---: | :---: | :---: | --- |
| **Kiosco** — leer (`kioscos`) | Sí | Sí | Sí | No | RLS `SELECT` (`mis_kioscos`) |
| **Kiosco** — editar configuración (`kioscos`) | Sí | Sí | No | No | RLS `UPDATE` (`mis_kioscos_admin`) |
| **Equipo** — listar miembros (`kiosco_miembros`) | Sí | Sí | Sí | No | RLS `SELECT` (`mis_kioscos`) |
| **Equipo** — agregar / cambiar rol / quitar | Sí | No | No | No | RLS `INSERT/UPDATE/DELETE` (`mis_kioscos_owner`) |
| **Productos** — consultar catálogo | Sí | Sí | Sí | No | RLS `SELECT` (`mis_kioscos`) |
| **Productos** — crear / editar precio / dar de baja | Sí | Sí | No | No | RLS `INSERT/UPDATE/DELETE` (`mis_kioscos_admin`) |
| **Productos** — editar columna `stock` por `UPDATE` | No | No | No | No | `GRANT UPDATE` por columna excluye `stock` |
| **Stock** — ajuste manual (`ajustar_stock`) | Sí | Sí | No | No | RPC `SECURITY DEFINER` + `es_admin()` |
| **Compras** — registrar compra (`registrar_compra`) | Sí | Sí | No | No | RPC `SECURITY DEFINER` + `es_admin()` |
| **Caja** — abrir / cerrar turno (`abrir_caja`, `cerrar_caja`) | Sí | Sí | Sí | No | RPC `SECURITY DEFINER` + `es_miembro()` |
| **Ventas** — registrar venta (`registrar_venta`) | Sí | Sí | Sí | No | RPC `SECURITY DEFINER` + precios server-side |
| **Ventas** — `INSERT`/`UPDATE`/`DELETE` directo | No | No | No | No | Sin `GRANT` ni políticas de escritura |
| **Ventas** — anular venta (`anular_venta`) | Sí | Sí | No | No | RPC `SECURITY DEFINER` + `es_admin()` |
| **Cuaderno** — ver / crear / editar contactos | Sí | Sí | Sí | No | RLS (`mis_kioscos`), `saldo_fiado` protegido |
| **Cuaderno** — registrar cargo/pago (`registrar_movimiento_cuaderno`) | Sí | Sí | Sí | No | RPC `SECURITY DEFINER` + `es_miembro()` |
| **Cuaderno** — borrar contacto | Sí | Sí | No | No | RLS `DELETE` (`mis_kioscos_admin`) |
| **Gastos** — crear gasto | Sí | Sí | Sí | No | RLS `INSERT` (`mis_kioscos`) |
| **Gastos** — editar / eliminar gasto | Sí | Sí | No | No | RLS `UPDATE/DELETE` (`mis_kioscos_admin`) |
| **Estadísticas y reportes** (`estadisticas_negocio`, `resumen_ventas`) | Sí | Sí | Sí | No | RPC `SECURITY DEFINER` + `es_miembro()` |
| **Escáner remoto** (`abrir/cerrar/resolver_sesion_scanner`) | Sí | Sí | Sí | No | RPC `SECURITY DEFINER` + `es_miembro()` |
| **Tablas internas** (`operaciones_idempotentes`, `kiosco_secuencias`) | No (directo) | No (directo) | No (directo) | No | Sin `GRANT` ni políticas para clientes |

---

## 4. Verificación Automatizada

Las garantías descritas arriba se verifican automáticamente en la suite de integración [`tests/integration/rls_seguridad.test.ts`](../tests/integration/rls_seguridad.test.ts):
- Aislamiento cruzado entre Kiosco A y Kiosco B (lectura, escritura y llamadas RPC con UUID ajeno).
- Bloqueo de `cajero` al intentar modificar precios de `productos`, ajustar stock manual o anular ventas.
- Bloqueo de `INSERT` directo sobre `ventas`, `venta_items` y `movimientos_stock` incluso para `owner`.
- Verificación en catálogos de sistema (`pg_class`) de que todas las tablas en `public` tienen `relrowsecurity = true` y `relforcerowsecurity = true`.
