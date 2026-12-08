/**
 * Mapeo seguro de errores de Supabase / PostgreSQL a mensajes en español
 * amigables para el usuario final, evitando filtrar detalles internos del
 * esquema (nombres de tablas, columnas, políticas RLS o constraints).
 */

const EXACT_MESSAGES: Record<string, string> = {
  'Invalid login credentials': 'Email o contraseña incorrectos.',
  'Email not confirmed': 'Confirmá tu email antes de ingresar.',
  'User already registered': 'Ese email ya tiene una cuenta.',
  'Password should be at least 6 characters': 'La contraseña debe tener al menos 6 caracteres.',
  'Signups not allowed for this instance': 'El registro está deshabilitado en este proyecto.',
  'Email rate limit exceeded': 'Demasiados intentos. Esperá unos minutos.',
  'JWT expired': 'La sesión venció. Volvé a iniciar sesión.',
  'No hay una caja abierta. Abrí la caja para vender.':
    'No hay una caja abierta. Abrí la caja para vender.',
  'Ya hay una caja abierta en este kiosco': 'Ya hay una caja abierta en este kiosco.',
  'La venta ya está anulada': 'La venta ya está anulada.',
  'No tenés acceso a este kiosco': 'No tenés permisos para operar en este kiosco.',
  'Tenés que iniciar sesión': 'Tenés que iniciar sesión para continuar.',
  'La venta no tiene productos': 'Agregá al menos un producto para registrar la venta.',
  'El descuento supera el subtotal': 'El descuento no puede superar el subtotal de la venta.',
  'El monto recibido es menor al total': 'El monto recibido es menor al total a cobrar.',
  'Algún producto no existe o fue dado de baja':
    'Uno de los productos ya no está disponible. Actualizá el catálogo e intentá de nuevo.',
  'El cliente de fiado no existe o está inactivo':
    'El cliente seleccionado no está disponible.',
  'No se puede anular una venta de una caja ya cerrada':
    'No se puede anular una venta perteneciente a una caja ya cerrada.',
  'Indicá el motivo de la anulación': 'Ingresá un motivo de al menos 3 caracteres para anular.',
  'Indicá el efectivo contado': 'Ingresá un importe válido para el efectivo contado.',
};

const DOMAIN_PREFIX_HANDLERS: { prefix: string; message: string }[] = [
  {
    prefix: 'STOCK_INSUFICIENTE',
    message: 'Stock insuficiente para completar la venta. Revisá las cantidades disponibles.',
  },
  {
    prefix: 'STOCK_NEGATIVO',
    message: 'El stock no puede quedar negativo.',
  },
  {
    prefix: 'TURNO_YA_CERRADO',
    message: 'Este turno de caja ya fue cerrado.',
  },
  {
    prefix: 'VENTA_YA_ANULADA',
    message: 'Esta venta ya fue anulada previamente.',
  },
  {
    prefix: 'PERMISO_DENEGADO',
    message: 'No tenés permisos suficientes para realizar esta operación.',
  },
];

const PG_CODE_MESSAGES: Record<string, string> = {
  '28000': 'Tenés que iniciar sesión para realizar esta operación.',
  '42501': 'No tenés permisos para realizar esta acción.',
  '23505': 'Ya existe un registro con esos datos (valor duplicado).',
  '23503': 'No se puede completar la operación porque faltan datos relacionados.',
  '23514': 'Alguno de los valores ingresados no cumple con las reglas permitidas.',
  '23502': 'Faltan completar datos obligatorios.',
  '22P02': 'El formato de los datos enviados no es válido.',
  '22023': 'Los datos ingresados no son válidos. Revisalos e intentá de nuevo.',
  '40001': 'Conflicto de concurrencia. Reintentá la operación.',
  '40P01': 'Conflicto temporal al procesar la operación. Intentá nuevamente.',
  '57014': 'La consulta tardó demasiado tiempo. Probá con un rango más acotado.',
  P0002: 'No encontramos el registro solicitado.',
  PGRST116: 'No encontramos el registro solicitado.',
  PGRST301: 'Tu sesión expiró o no tenés permisos. Volvé a iniciar sesión.',
  PGRST204: 'No se pudo completar la operación con el servidor.',
};

const SCHEMA_LEAK_PATTERNS = [
  /relation\s+"[^"]+"/i,
  /column\s+"[^"]+"/i,
  /row-level security policy/i,
  /violates\s+(?:unique|check|foreign key|not-null)\s+constraint/i,
  /permission denied for (?:table|function|schema|relation)/i,
  /syntax error at or near/i,
  /schema\s+"[^"]+"/i,
  /public\.[a-z_]+/i,
];

function readField(error: unknown, field: 'message' | 'code'): string | undefined {
  if (typeof error !== 'object' || error === null || !(field in error)) return undefined;
  const value = (error as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : undefined;
}

function containsSchemaDetails(message: string): boolean {
  return SCHEMA_LEAK_PATTERNS.some((pattern) => pattern.test(message));
}

function matchDomainPrefix(message: string): string | undefined {
  for (const entry of DOMAIN_PREFIX_HANDLERS) {
    if (message.startsWith(entry.prefix)) {
      return entry.message;
    }
  }
  return undefined;
}

/** Mensaje seguro en español listo para mostrar en UI (nunca filtra el esquema SQL). */
export function getErrorMessage(error: unknown): string {
  if (!error) return 'Ocurrió un error inesperado.';

  if (typeof error === 'string') {
    const domain = matchDomainPrefix(error);
    if (domain) return domain;
    if (EXACT_MESSAGES[error]) return EXACT_MESSAGES[error];
    return containsSchemaDetails(error) ? 'No se pudo completar la operación.' : error;
  }

  const message = readField(error, 'message') ?? '';
  const code = readField(error, 'code');

  if (message) {
    const domain = matchDomainPrefix(message);
    if (domain) return domain;
    if (EXACT_MESSAGES[message]) return EXACT_MESSAGES[message];
  }

  if (code && PG_CODE_MESSAGES[code]) {
    return PG_CODE_MESSAGES[code];
  }

  if (!message || containsSchemaDetails(message)) {
    return 'Ocurrió un error inesperado al procesar la operación.';
  }

  return message;
}

/** Errores de RLS / permisos que conviene mostrar distinto. */
export function isPermissionError(error: unknown): boolean {
  const code = readField(error, 'code');
  const message = readField(error, 'message') ?? '';
  return code === '42501' || code === 'PGRST301' || message.startsWith('PERMISO_DENEGADO');
}

export function isUniqueViolation(error: unknown): boolean {
  return readField(error, 'code') === '23505';
}
