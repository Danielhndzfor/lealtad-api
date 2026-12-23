// Google Wallet: pases de lealtad. Una cuenta emisora de darel; una clase por negocio y un objeto por tarjeta.
// Sin librerías de Google: el JWT y el token se firman con node:crypto.
import { createSign } from 'node:crypto';
import { BusinessException } from '../errors.js';

const API = 'https://walletobjects.googleapis.com/walletobjects/v1';
const ALCANCE = 'https://www.googleapis.com/auth/wallet_object.issuer';
const b64 = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');

export function firmarJwt(payload, clavePrivada) {
  const cuerpo = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(payload)}`;
  return `${cuerpo}.${createSign('RSA-SHA256').update(cuerpo).sign(clavePrivada).toString('base64url')}`;
}

const texto = (valor) => ({ defaultValue: { language: 'es-MX', value: valor } });
const imagen = (uri, descripcion) => ({ sourceUri: { uri }, contentDescription: texto(descripcion) });

// Portada del pase: título (premio), sellos como símbolos, titular y conteo arriba del QR.
const campo = (fieldPath) => ({ fields: [{ fieldPath }] });
const PORTADA = [{ oneItem: { item: { firstValue: campo("object.textModulesData['sellos']") } } }];
const JUNTO_AL_QR = {
  firstTopDetail: { fieldSelector: campo('object.accountName') },
  secondTopDetail: { fieldSelector: campo('object.loyaltyPoints.balance') },
  firstBottomDetail: { fieldSelector: campo("object.textModulesData['proximo']") },
};

// Símbolo de cada icono del programa. El texto del pase no admite dibujos: lo pendiente es un círculo vacío.
const SIMBOLOS = { circulo: '●', estrella: '★', corazon: '♥', cafe: '☕', pan: '🥐', hamburguesa: '🥪', tijeras: '✂' };

function filaDeSellos({ sellos, sellosTotal, premios = [] }, icono) {
  return Array.from({ length: sellosTotal }, (_, i) => {
    if (i < sellos) return SIMBOLOS[icono] ?? SIMBOLOS.circulo;
    return premios.some((p) => p.enSello === i + 1) ? '🎁' : '○';
  }).join(' ');
}

/** Clase del negocio: lo que se comparte en todas sus tarjetas. */
export function claseDe(emisor, p) {
  return {
    id: `${emisor}.${p.negocio.id}`,
    issuerName: p.negocio.nombre,
    // El premio final. Google exige este campo y rechaza los espacios: sin premio va un carácter invisible.
    programName: p.negocio.premio ? `Gana: ${p.negocio.premio}` : '\u200B',
    accountNameLabel: 'Titular',
    classTemplateInfo: {
      cardTemplateOverride: { cardRowTemplateInfos: PORTADA },
      cardBarcodeSectionDetails: JUNTO_AL_QR,
    },
    programLogo: imagen(p.logo, `Logo de ${p.negocio.nombre}`),
    hexBackgroundColor: p.negocio.colorFondo,
    reviewStatus: 'UNDER_REVIEW',
    countryCode: 'MX',
    multipleDevicesAndHoldersAllowedStatus: 'ONE_USER_ALL_DEVICES',
    ...(p.negocio.fotoUrl ? { heroImage: imagen(p.negocio.fotoUrl, 'Foto de la tarjeta') } : {}),
    ...(p.enlaces.length ? { linksModuleData: { uris: p.enlaces } } : {}),
  };
}

/** Objeto de una tarjeta: titular, sellos, premios y el QR que lee el escáner. */
export function objetoDe(emisor, p) {
  const { tarjeta } = p;
  // Encabezado invisible: la fila de símbolos se entiende sola.
  const modulos = [{ id: 'sellos', header: '\u200B', body: filaDeSellos(tarjeta, p.negocio.icono) }];
  if (tarjeta.premiosPendientes.length) {
    modulos.push({ id: 'pendientes', header: 'Premios por canjear', body: tarjeta.premiosPendientes.map((x) => x.descripcion).join('\n') });
  }
  // Con un solo premio el título ya lo dice. Se muestra si hay varios o si la tarjeta conserva reglas anteriores.
  const proximo = tarjeta.proximoPremio;
  if (proximo && (tarjeta.premios?.length !== 1 || proximo.descripcion !== p.negocio.premio)) {
    const falta = proximo.faltan === 1 ? 'Te falta 1 sello' : `Te faltan ${proximo.faltan} sellos`;
    modulos.push({ id: 'proximo', header: 'Próximo premio', body: `${falta}: ${proximo.descripcion}` });
  }
  if (p.marcaDarel) modulos.push({ id: 'marca', header: ' ', body: 'Hecho con darel' });
  return {
    id: `${emisor}.${tarjeta.id}`,
    classId: `${emisor}.${p.negocio.id}`,
    state: p.activa ? 'ACTIVE' : 'INACTIVE',
    accountName: tarjeta.nombre ?? 'Tarjeta dada de baja',
    accountId: tarjeta.id.slice(0, 8).toUpperCase(),
    loyaltyPoints: { label: 'Sellos', balance: { string: `${tarjeta.sellos} / ${tarjeta.sellosTotal}` } },
    secondaryLoyaltyPoints: { label: 'Completadas', balance: { int: tarjeta.completadas } },
    barcode: { type: 'QR_CODE', value: p.qr, alternateText: tarjeta.id.slice(0, 8).toUpperCase() },
    textModulesData: modulos,
    // Quita las imágenes de sellos de los pases creados con diseños anteriores.
    imageModulesData: [],
    heroImage: null,
  };
}

export function crearWalletGoogle({ emisor, cuenta, logoPorDefecto, origenWeb, http = globalThis.fetch, ahora = () => Date.now() } = {}) {
  if (!emisor || !cuenta) {
    const falta = async () => { throw new BusinessException('WAL-001'); };
    return { activo: false, enlaceGuardar: falta, actualizar: async () => {} };
  }
  let token = null;
  // Última clase enviada por negocio: si no cambió, no se vuelve a mandar y el botón responde antes.
  const clases = new Map();

  async function accessToken() {
    if (token && token.vence > ahora() + 60_000) return token.valor;
    const iat = Math.floor(ahora() / 1000);
    const assertion = firmarJwt({ iss: cuenta.client_email, scope: ALCANCE, aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600 }, cuenta.private_key);
    const r = await http('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`Token de Google: ${r.status}`);
    const j = await r.json();
    token = { valor: j.access_token, vence: ahora() + j.expires_in * 1000 };
    return token.valor;
  }

  async function llamar(metodo, ruta, cuerpo) {
    return http(`${API}/${ruta}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
      signal: AbortSignal.timeout(8000),
    });
  }

  /** Crea el recurso; si ya existe lo actualiza. */
  async function guardar(recurso, cuerpo) {
    let r = await llamar('POST', recurso, cuerpo);
    if (r.status === 409) r = await llamar('PATCH', `${recurso}/${encodeURIComponent(cuerpo.id)}`, cuerpo);
    if (!r.ok) throw new Error(`Google Wallet ${recurso}: ${r.status} ${(await r.text()).slice(0, 300)}`);
  }

  return {
    activo: true,
    /** Deja lista la clase y el objeto, y devuelve el enlace "Agregar a Google Wallet". */
    async enlaceGuardar(p) {
      const logo = p.negocio.logoUrl ?? logoPorDefecto;
      if (!logo) throw new BusinessException('WAL-002');
      const datos = { ...p, logo };
      try {
        const clase = claseDe(emisor, datos);
        const huella = JSON.stringify(clase);
        if (clases.get(clase.id) !== huella) {
          await guardar('loyaltyClass', clase).catch((err) => {
            if (!err.message.includes('program name')) throw err;
            console.warn('Google no aceptó el título invisible; se usa el nombre del negocio.');
            return guardar('loyaltyClass', { ...clase, programName: datos.negocio.nombre });
          });
          clases.set(clase.id, huella);
        }
        const objeto = objetoDe(emisor, datos);
        await guardar('loyaltyObject', objeto);
        const iat = Math.floor(ahora() / 1000);
        const jwt = firmarJwt(
          { iss: cuenta.client_email, aud: 'google', typ: 'savetowallet', iat, origins: [origenWeb], payload: { loyaltyObjects: [{ id: objeto.id }] } },
          cuenta.private_key,
        );
        return `https://pay.google.com/gp/v/save/${jwt}`;
      } catch (err) {
        if (err instanceof BusinessException) throw err;
        console.error(err.message);
        throw new BusinessException('WAL-003');
      }
    },
    /** Pone al día el pase y, si se pide, manda un aviso con notificación. Un 404 es un pase que aún no se guardó. */
    async actualizar(p, mensaje) {
      const objeto = objetoDe(emisor, p);
      const r = await llamar('PATCH', `loyaltyObject/${encodeURIComponent(objeto.id)}`, objeto);
      if (r.status === 404) return;
      if (!r.ok) throw new Error(`Google Wallet PATCH: ${r.status} ${(await r.text()).slice(0, 300)}`);
      if (mensaje) {
        const a = await llamar('POST', `loyaltyObject/${encodeURIComponent(objeto.id)}/addMessage`, {
          message: { header: mensaje.titulo, body: mensaje.cuerpo, messageType: 'TEXT_AND_NOTIFY' },
        });
        if (!a.ok) throw new Error(`Google Wallet addMessage: ${a.status}`);
      }
    },
  };
}
