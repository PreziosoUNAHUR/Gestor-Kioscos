/**
 * Variables públicas de Expo (`EXPO_PUBLIC_*` se inlinean en el bundle).
 *
 * La app nunca debe crashear por falta de configuración: si faltan las claves
 * mostramos una pantalla de ayuda en el layout raíz (ver `ConfigNotice`).
 */
const rawUrl = (process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').trim();
const rawKey = (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '').trim();

export const SUPABASE_URL = rawUrl;
export const SUPABASE_ANON_KEY = rawKey;

function isValidSupabaseUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.hostname.includes('tu-proyecto') || parsed.hostname.includes('placeholder')) {
      return false;
    }
    if (parsed.protocol === 'https:') return Boolean(parsed.hostname);
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export const isSupabaseConfigured =
  isValidSupabaseUrl(SUPABASE_URL) && SUPABASE_ANON_KEY.length > 40;

/** Host legible para mostrar en Ajustes (sin exponer la key). */
export const supabaseHost = (() => {
  try {
    return new URL(SUPABASE_URL).host;
  } catch {
    return null;
  }
})();
