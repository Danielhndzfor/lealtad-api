// Une la tarjeta de la base con los pases de wallet.
import { config } from '../config.js';
import { hmac, sha256 } from '../security.js';
import { suscripcionDe, versionVigente, vistaTarjeta } from './dominio.js';
import { crearWalletGoogle } from './wallet-google.js';

export function crearWallet(config) {
  const g = config.wallet.google;
  return { google: crearWalletGoogle(g ? { ...g, origenWeb: new URL(config.webUrl).origin } : {}) };
}

/** Lo que dibuja la imagen de sellos. */
export async function datosSellos(db, tarjetaId) {
  const t = await db.una(
    `SELECT p.color_fondo AS color, p.icono FROM tarjetas t JOIN programas p ON p.negocio_id = t.negocio_id WHERE t.id = $1`,
    [tarjetaId],
  );
  if (!t) return null;
  const v = await vistaTarjeta(db, tarjetaId);
  return { color: t.color, icono: t.icono, total: v.sellosTotal, sellos: v.sellos, premios: v.premios };
}

export const firmaSellos = (tarjetaId) => hmac(`sellos|${tarjetaId}`).slice(0, 32);

/** Dirección pública de la imagen. Cambia con cada sello para que Google no use la copia anterior. */
async function urlSellos(db, tarjetaId) {
  if (!config.apiUrl) return null;
  // 'v4' es la versión del dibujo: súbela al cambiarlo para que no se quede la imagen guardada.
  const version = sha256(`v4|${JSON.stringify(await datosSellos(db, tarjetaId))}`).slice(0, 12);
  return `${config.apiUrl}/img/sellos/${tarjetaId}/${firmaSellos(tarjetaId)}.png?v=${version}`;
}

/** Todo lo que un pase necesita saber de una tarjeta, respetando el paquete del negocio. */
export async function cargarPase(db, tarjetaId) {
  const t = await db.una(
    `SELECT t.negocio_id, t.qr_token, t.activa, n.nombre, n.logo_url AS "logoUrl", n.estado, p.nombre AS programa,
            p.color_fondo AS "colorFondo", p.foto_url AS "fotoUrl", p.enlaces, p.icono
       FROM tarjetas t JOIN negocios n ON n.id = t.negocio_id JOIN programas p ON p.negocio_id = t.negocio_id WHERE t.id = $1`,
    [tarjetaId],
  );
  if (!t) return null;
  const { funciones } = await suscripcionDe(db, t.negocio_id);
  const enlaces = funciones.includes('enlaces')
    ? [['instagram', 'Instagram'], ['whatsapp', 'WhatsApp'], ['ubicacion', 'Cómo llegar']]
        .filter(([k]) => t.enlaces?.[k]).map(([k, d]) => ({ uri: t.enlaces[k], description: d, id: k }))
    : [];
  // El título del pase es de todo el negocio, así que sale del programa vigente.
  const premio = (await versionVigente(db, t.negocio_id))?.premios.at(-1)?.descripcion ?? null;
  return {
    funciones,
    activa: t.activa && t.estado === 'activo',
    qr: t.qr_token,
    marcaDarel: !funciones.includes('sin_marca'),
    enlaces,
    sellosUrl: await urlSellos(db, tarjetaId),
    negocio: {
      premio, icono: t.icono, id: t.negocio_id, nombre: t.nombre, programa: t.programa, colorFondo: t.colorFondo, logoUrl: t.logoUrl,
      fotoUrl: funciones.includes('foto') ? t.fotoUrl : null,
    },
    tarjeta: await vistaTarjeta(db, tarjetaId),
  };
}

/**
 * Actualiza el pase de Google si la tarjeta tiene uno. No espera ni falla hacia quien llama:
 * un problema del wallet nunca debe impedir sellar o canjear.
 */
export function sincronizarPase({ db, wallet }, tarjetaId, aviso = null) {
  if (!wallet?.google.activo) return;
  (async () => {
    const guardado = await db.una(`SELECT 1 FROM pases_wallet WHERE tarjeta_id = $1 AND plataforma = 'google'`, [tarjetaId]);
    if (!guardado) return;
    const datos = await cargarPase(db, tarjetaId);
    if (!datos) return;
    await wallet.google.actualizar(datos, datos.funciones.includes('avisos.automaticos') ? mensajeDe(datos, aviso) : null);
  })().catch((err) => console.error('No se pudo actualizar el pase de wallet:', err.message));
}

function mensajeDe(datos, aviso) {
  if (!aviso) return null;
  if (aviso.premios?.length) return { titulo: '¡Ganaste un premio!', cuerpo: `${aviso.premios.join(', ')} en ${datos.negocio.nombre}. Pídelo en tu próxima visita.` };
  if (datos.tarjeta.proximoPremio?.faltan === 1) {
    return { titulo: 'Te falta 1 sello', cuerpo: `Un sello más y ganas: ${datos.tarjeta.proximoPremio.descripcion}.` };
  }
  return null;
}
