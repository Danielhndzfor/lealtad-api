// Catálogo de errores. El código (p. ej. TAR-002) identifica el problema sin ambigüedad.
// GEN: petición · SYS: servidor · AUT: acceso · NEG: negocio · PLAN: paquete
// EQP: equipo · PROG: programa · TAR: tarjetas y sellos
const def = (status, nombre, mensaje) => ({ status, nombre, mensaje });

export const ERRORES = {
  'GEN-001': def(400, 'VALIDACION', 'Hay datos no válidos en la solicitud'),
  'GEN-002': def(400, 'JSON_INVALIDO', 'El cuerpo no es un JSON válido'),
  'GEN-003': def(404, 'RUTA_NO_ENCONTRADA', 'La ruta no existe'),
  'GEN-004': def(429, 'DEMASIADAS_SOLICITUDES', 'Demasiados intentos, espera unos minutos'),
  'GEN-005': def(413, 'CUERPO_MUY_GRANDE', 'La solicitud es demasiado grande'),
  'GEN-006': def(409, 'CONFLICTO', 'El registro ya existe'),
  'SYS-001': def(500, 'ERROR_INTERNO', 'Ocurrió un error interno'),
  'SYS-002': def(503, 'BASE_DE_DATOS_NO_DISPONIBLE', 'La base de datos no está disponible'),
  'AUT-001': def(401, 'NO_AUTENTICADO', 'Inicia sesión para continuar'),
  'AUT-002': def(401, 'CREDENCIALES_INVALIDAS', 'Correo o contraseña incorrectos'),
  'AUT-003': def(403, 'SIN_PERMISO', 'No tienes permiso para esta acción'),
  'AUT-005': def(400, 'CODIGO_INVALIDO', 'El código no es válido o ya venció'),
  'AUT-006': def(403, 'ORIGEN_NO_PERMITIDO', 'Origen no permitido'),
  'NEG-001': def(404, 'NEGOCIO_NO_ENCONTRADO', 'No encontramos ese negocio'),
  'NEG-002': def(403, 'NEGOCIO_SUSPENDIDO', 'El negocio está suspendido'),
  'NEG-003': def(402, 'SUSCRIPCION_VENCIDA', 'La suscripción del negocio venció'),
  'PLAN-001': def(403, 'FUNCION_NO_INCLUIDA', 'El paquete no incluye esta función'),
  'PLAN-002': def(403, 'LIMITE_DE_PERSONAL', 'El paquete no permite más personal'),
  'PLAN-003': def(403, 'LIMITE_DE_CLIENTES', 'El negocio no puede registrar más clientes por ahora'),
  'PLAN-004': def(409, 'PAQUETE_PAGADO_VIGENTE', 'El negocio tiene un paquete pagado vigente: la prueba lo reemplazaría'),
  'EQP-001': def(404, 'MIEMBRO_NO_ENCONTRADO', 'No encontramos a esa persona en el equipo'),
  'EQP-002': def(409, 'YA_ES_MIEMBRO', 'Esa persona ya forma parte del equipo'),
  'IMG-001': def(503, 'ALMACEN_NO_CONFIGURADO', 'La subida de imágenes no está disponible por ahora'),
  'IMG-002': def(404, 'IMAGEN_NO_SUBIDA', 'No encontramos la imagen subida'),
  'IMG-003': def(400, 'IMAGEN_NO_VALIDA', 'La imagen no es válida: usa PNG, JPG o WebP dentro del tamaño permitido'),
  'WAL-001': def(503, 'WALLET_NO_CONFIGURADO', 'El wallet no está disponible por ahora'),
  'WAL-002': def(409, 'FALTA_LOGO', 'El negocio necesita un logo para ofrecer su tarjeta en el wallet'),
  'WAL-003': def(502, 'WALLET_NO_RESPONDE', 'No pudimos crear el pase, intenta de nuevo en unos minutos'),
  'PAG-001': def(503, 'PAGOS_NO_CONFIGURADOS', 'El cobro en línea no está disponible por ahora'),
  'PAG-002': def(502, 'PAGOS_NO_RESPONDE', 'No pudimos conectar con el cobro, intenta de nuevo en unos minutos'),
  'PAG-003': def(409, 'SIN_COBRO_ACTIVO', 'Este negocio aún no tiene un cobro en línea; elige un paquete para empezar'),
  'PROG-001': def(409, 'PROGRAMA_SIN_PUBLICAR', 'El negocio aún no publica su tarjeta'),
  'TAR-001': def(404, 'TARJETA_NO_ENCONTRADA', 'No encontramos esa tarjeta'),
  'TAR-002': def(409, 'SELLO_RECIENTE', 'Esta tarjeta recibió un sello hace poco, confirma para sumar otro'),
  'TAR-003': def(404, 'PREMIO_NO_ENCONTRADO', 'No encontramos ese premio'),
  'TAR-004': def(409, 'PREMIO_YA_CANJEADO', 'Ese premio ya se canjeó'),
  'TAR-005': def(409, 'NO_SE_PUEDE_DESHACER', 'Ese movimiento ya no se puede deshacer'),
  'TAR-006': def(409, 'OPERACION_REPETIDA', 'El identificador de operación ya se usó en otro movimiento'),
};

export class BusinessException extends Error {
  constructor(codigo, detalles) {
    super(ERRORES[codigo].mensaje);
    this.name = 'BusinessException';
    this.codigo = codigo;
    this.detalles = detalles;
  }
}

const SIN_BASE = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', '57P01', '57P03', '53300', '3D000', '28P01']);

// Traduce fallas de librerías al catálogo, sin exponer su texto al cliente.
function codigoDe(err) {
  if (err instanceof BusinessException) return err.codigo;
  if (err.type === 'entity.parse.failed') return 'GEN-002';
  if (err.type === 'entity.too.large') return 'GEN-005';
  if (err.code === '23505') return 'GEN-006';
  if (err.code === '22P02' || err.code === '22021' || (err.status >= 400 && err.status < 500)) return 'GEN-001';
  if (SIN_BASE.has(err.code)) return 'SYS-002';
  return 'SYS-001';
}

// eslint-disable-next-line no-unused-vars
export function manejadorDeErrores(err, req, res, _next) {
  const codigo = codigoDe(err);
  const { status, nombre, mensaje } = ERRORES[codigo];
  if (status >= 500) console.error(`[${req.id}] ${codigo} ${req.method} ${req.route?.path ?? ''}`, err);
  res.status(status).json({
    error: { codigo, nombre, mensaje, detalles: err.detalles, solicitud: req.id },
  });
}
