# Guía de Despliegue — Gestor Kioscos

Esta guía cubre el despliegue completo en producción de **Gestor Kioscos** (Supabase Cloud + Expo Web + EAS Build para Android/iOS).

---

## 1. Prerrequisitos

- Node.js 20+ y npm 10+.
- Una cuenta en [Supabase Cloud](https://supabase.com) con un proyecto creado.
- Para builds nativos en la nube: cuenta en [Expo / EAS](https://expo.dev) (`npx eas-cli@latest login`).
- CLI de Supabase disponible vía `npx supabase`.

---

## 2. Base de datos en Supabase Cloud

### 2.1 Vincular el proyecto y aplicar migraciones
Ejecutá las migraciones en orden estricto mediante la CLI (recomendado):

```bash
npx supabase login
npx supabase link --project-ref <TU_PROJECT_REF>
npx supabase db push
```

Esto aplica automáticamente todas las migraciones de `supabase/migrations/`:
1. `20261031000000_schema.sql` — Esquema base, tablas y triggers.
2. `20261031000100_realtime_scanner.sql` — Políticas de canales privados Realtime.
3. `20261031000200_scanner_sesiones.sql` — Sesiones con código de 6 caracteres.
4. `20261031000300_reportes.sql` — RPC `resumen_ventas`.
5. `20261104000000_cuaderno.sql` — Clientes, fiados y proveedores.
6. `20261104000100_estadisticas.sql` — Motor de estadísticas en servidor.
7. `20261208000000_integridad_concurrencia.sql` — Idempotencia, secuencias y bloqueos `FOR UPDATE`.
8. `20261208000100_seguridad_rls_rbac.sql` — `FORCE ROW LEVEL SECURITY`, RBAC y endurecimiento `SECURITY DEFINER`.
9. `20261208000200_rendimiento_estadisticas.sql` — Índices compuestos y optimización de `estadisticas_negocio`.

> [!WARNING]
> **No ejecutes `supabase/seed.sql` en producción.** El archivo `seed.sql` contiene cuentas demo con contraseñas públicas (`Demo1234!`) destinadas únicamente a desarrollo local.

### 2.2 Configurar Realtime (obligatorio para el escáner remoto)
En Supabase Dashboard → **Realtime → Settings**:
- Desactivá **"Allow public access"**.
- De esta manera sólo funcionan canales privados (`private: true`) protegidos por RLS sobre `realtime.messages` y `public.puede_usar_canal_scanner()`.

### 2.3 Configurar Authentication URLs
En Supabase Dashboard → **Authentication → URL Configuration**:
- **Site URL**: `https://tu-dominio-web.com`
- **Redirect URLs**:
  - `https://tu-dominio-web.com/**`
  - `http://localhost:8081/**` (sólo si necesitás pruebas locales contra staging)
  - `gestorkioscos://**` (esquema nativo definido en `app.json`)
- En **Authentication → Providers → Email**:
  - Habilitá el proveedor **Email**.
  - En producción mantené activo **Confirm email** con un proveedor SMTP propio (Resend, Postmark o SendGrid) configurado en **Authentication → SMTP Settings**.

---

## 3. Variables de Entorno

Copiá `.env.example` a `.env` (nunca se commitea):

```bash
EXPO_PUBLIC_SUPABASE_URL=https://<TU_PROJECT_REF>.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=<TU_ANON_KEY_PUBLICA>
```

> [!IMPORTANT]
> Nunca incluyas `SUPABASE_SERVICE_ROLE_KEY` en variables `EXPO_PUBLIC_*` ni en el bundle de la app. La seguridad real depende de RLS forzado y de las RPCs `SECURITY DEFINER` en PostgreSQL.

---

## 4. Despliegue Web (SPA estático)

### 4.1 Generar el bundle de producción
```bash
npm run export:web
# equivalente a: npx expo export --platform web
```

La salida queda en `dist/`.

### 4.2 Publicar en Vercel / Netlify / Cloudflare Pages
- **Build command**: `npx expo export --platform web`
- **Output directory**: `dist`
- **Variables de entorno** en el panel del hosting:
  - `EXPO_PUBLIC_SUPABASE_URL`
  - `EXPO_PUBLIC_SUPABASE_ANON_KEY`
- **SPA Fallback**: asegurate de redirigir rutas desconocidas a `/index.html` (Expo Router web usa rutas cliente como `/productos`, `/cuaderno`, `/estadisticas`, `/caja`, `/ajustes`).

---

## 5. Builds Nativos (Android / iOS) con EAS

El proyecto usa **Continuous Native Generation (CNG)**: las carpetas `ios/` y `android/` no se versionan ni editan a mano; se generan a partir de `app.json`.

### 5.1 Inicializar EAS (una sola vez)
```bash
npx eas-cli@latest login
npx eas-cli@latest build:configure
```

### 5.2 Configurar secretos de EAS
```bash
npx eas-cli@latest env:create --name EXPO_PUBLIC_SUPABASE_URL --value https://<TU_PROJECT_REF>.supabase.co --environment production
npx eas-cli@latest env:create --name EXPO_PUBLIC_SUPABASE_ANON_KEY --value <TU_ANON_KEY> --environment production
```

### 5.3 Compilar y publicar
```bash
# Development build (necesario para cámara / módulos nativos fuera de Expo Go)
npx eas-cli@latest build --profile development --platform android

# Producción Android (.aab) e iOS (.ipa)
npx eas-cli@latest build --profile production --platform android
npx eas-cli@latest build --profile production --platform ios

# Envío a tiendas
npx eas-cli@latest submit --platform android
npx eas-cli@latest submit --platform ios

# Actualizaciones OTA (cambios JS/TS sin cambios nativos)
npx eas-cli@latest update --branch production --message "Actualización operativa"
```

---

## 6. Checklist Post-Despliegue

1. Verificá que `select relname, relrowsecurity, relforcerowsecurity from pg_class` en `public` devuelva `t / t` en las 15 tablas.
2. Iniciá sesión en la web de producción con un usuario `owner`, abrí caja, creá un producto, cobrá una venta y confirmá que **Estadísticas** refleja el movimiento.
3. Probá iniciar sesión con un usuario `cajero` y verificá que puede cobrar ventas pero no editar precios ni anular tickets.
4. Revisá los logs estructurados en consola JSON (`src/lib/logger.ts`) para confirmar `correlationId` y latencias (`durationMs`) normales en las RPCs.
