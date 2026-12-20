import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { BusinessException } from './errors.js';

export const COOKIE = 'sid';
const COSTO = 12;
// Se compara contra este hash cuando el correo no existe, para tardar lo mismo.
const HASH_FALSO = bcrypt.hashSync('sin-usuario', COSTO);

export const sha256 = (v) => createHash('sha256').update(v).digest('hex');
export const hmac = (v) => createHmac('sha256', config.secreto).update(v).digest('hex');
export const nuevoToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const nuevoCodigo = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const hashPassword = (p) => bcrypt.hash(p, COSTO);
export const passwordValida = async (p, hash) => (await bcrypt.compare(p, hash || HASH_FALSO)) && Boolean(hash);
export const iguales = (a, b) => timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

export function leerCookie(req, nombre) {
  for (const parte of (req.headers.cookie || '').split(';')) {
    const [clave, ...valor] = parte.trim().split('=');
    if (clave === nombre) return valor.join('=');
  }
  return null;
}

export const opcionesCookie = () => ({ httpOnly: true, sameSite: 'strict', secure: config.produccion, path: '/' });

// Con cookie, un sitio ajeno no debe poder escribir en nombre del usuario.
function exigirOrigen(req) {
  const origen = req.get('origin');
  if (!origen || req.method === 'GET' || config.corsOrigins.includes(origen)) return;
  if (URL.parse(origen)?.host !== req.get('host')) throw new BusinessException('AUT-006');
}

/** Devuelve la sesión con su negocio, rol y permisos, o lanza AUT-001. */
export async function cargarSesion(db, req) {
  const bearer = req.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  const token = bearer || leerCookie(req, COOKIE);
  if (!token) throw new BusinessException('AUT-001');
  if (!bearer) exigirOrigen(req);

  const s = await db.una(
    `SELECT s.id, s.usuario_id AS "usuarioId", s.negocio_id AS "negocioId", s.cliente,
            u.rol_plataforma_id AS "rolPlataformaId", m.rol_id AS "rolId", r.codigo AS rol,
            n.estado AS "estadoNegocio", m.activo
       FROM sesiones s
       JOIN usuarios u ON u.id = s.usuario_id AND u.estado = 'activo'
       LEFT JOIN miembros m ON m.usuario_id = s.usuario_id AND m.negocio_id = s.negocio_id
       LEFT JOIN roles r ON r.id = m.rol_id
       LEFT JOIN negocios n ON n.id = s.negocio_id
      WHERE s.token_hash = $1 AND s.revocada_en IS NULL AND s.vence_en > now()`,
    [sha256(token)],
  );
  if (!s || (s.negocioId && !s.activo)) throw new BusinessException('AUT-001');

  const { rows } = await db.query(
    `SELECT p.codigo FROM rol_permisos rp JOIN permisos p ON p.id = rp.permiso_id WHERE rp.rol_id = ANY($1::uuid[])`,
    [[s.rolId, s.rolPlataformaId].filter(Boolean)],
  );
  s.permisos = new Set(rows.map((r) => r.codigo));

  // La sesión de la app se renueva mientras se use (vence tras 90 días sin actividad).
  if (s.cliente === 'app') {
    await db.query(`UPDATE sesiones SET vence_en = now() + interval '90 days' WHERE id = $1 AND vence_en < now() + interval '89 days'`, [s.id]);
  }
  return s;
}
