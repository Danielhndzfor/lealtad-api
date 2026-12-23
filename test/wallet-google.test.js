// Sin red ni base de datos: Google se simula y las llaves se generan al vuelo.
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, test } from 'node:test';
import { claseDe, crearWalletGoogle, objetoDe } from '../src/lib/wallet-google.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const cuenta = { client_email: 'wallet@proyecto.iam.gserviceaccount.com', private_key: privateKey };
const EMISOR = '3388000000023259576';

const pase = (extra = {}) => ({
  activa: true, qr: 'qr-secreto', marcaDarel: true, enlaces: [{ uri: 'https://instagram.com/luna', description: 'Instagram', id: 'instagram' }],
  negocio: { id: 'neg-1', nombre: 'Café Luna', programa: 'Café Luna', colorFondo: '#303b65', logoUrl: 'https://img.mx/logo.png', fotoUrl: null },
  tarjeta: {
    id: 'abcdef12-0000-0000-0000-000000000000', nombre: 'Ana López', sellos: 3, completadas: 1, sellosTotal: 5,
    premiosPendientes: [{ id: 'p1', descripcion: 'Galleta' }], proximoPremio: { enSello: 5, descripcion: 'Café gratis', faltan: 2 },
  },
  ...extra,
});

function simulador(respuestas = {}) {
  const llamadas = [];
  const http = async (url, op = {}) => {
    llamadas.push({ url: String(url), metodo: op.method, cuerpo: op.body });
    const clave = `${op.method} ${String(url).replace(/^https:\/\/[^/]+/, '').split('?')[0]}`;
    const r = respuestas[clave] ?? { status: 200, json: {} };
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.json, text: async () => '' };
  };
  return { http, llamadas };
}
const TOKEN = { 'POST /token': { status: 200, json: { access_token: 'tok', expires_in: 3600 } } };
const crear = (sim) => crearWalletGoogle({ emisor: EMISOR, cuenta, logoPorDefecto: null, origenWeb: 'https://lealtad.darel.mx', http: sim.http });

describe('Google Wallet', () => {
  test('el objeto lleva titular, sellos, QR y avisos de premios', () => {
    const o = objetoDe(EMISOR, pase());
    assert.equal(o.accountName, 'Ana López');
    assert.equal(o.loyaltyPoints.balance.string, '3 / 5');
    assert.equal(o.secondaryLoyaltyPoints.balance.int, 1);
    assert.deepEqual(o.barcode, { type: 'QR_CODE', value: 'qr-secreto', alternateText: 'ABCDEF12' });
    assert.equal(o.classId, `${EMISOR}.neg-1`);
    assert.match(o.textModulesData.map((m) => m.body).join('|'), /Galleta.*Te faltan 2 sellos: Café gratis.*Hecho con darel/s);
    assert.equal(objetoDe(EMISOR, pase({ activa: false })).state, 'INACTIVE');
  });

  test('el enlace de guardado es un JWT firmado con la llave de la cuenta', async () => {
    const sim = simulador({ ...TOKEN, 'POST /walletobjects/v1/loyaltyClass': { status: 200 }, 'POST /walletobjects/v1/loyaltyObject': { status: 200 } });
    const url = await crear(sim).enlaceGuardar(pase());
    const jwt = url.replace('https://pay.google.com/gp/v/save/', '');
    const [h, p, f] = jwt.split('.');
    assert.ok(createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, f, 'base64url'));
    const cuerpo = JSON.parse(Buffer.from(p, 'base64url'));
    assert.equal(cuerpo.iss, cuenta.client_email);
    assert.equal(cuerpo.typ, 'savetowallet');
    assert.deepEqual(cuerpo.origins, ['https://lealtad.darel.mx']);
    assert.equal(cuerpo.payload.loyaltyObjects[0].id, `${EMISOR}.abcdef12-0000-0000-0000-000000000000`);
  });

  test('si la clase ya existe (409) la actualiza', async () => {
    const sim = simulador({ ...TOKEN, 'POST /walletobjects/v1/loyaltyClass': { status: 409 }, [`PATCH /walletobjects/v1/loyaltyClass/${encodeURIComponent(`${EMISOR}.neg-1`)}`]: { status: 200 } });
    await crear(sim).enlaceGuardar(pase());
    assert.ok(sim.llamadas.some((l) => l.metodo === 'PATCH' && l.url.includes('/loyaltyClass/')));
  });

  test('sin logo ni logo por defecto responde WAL-002', async () => {
    const sim = simulador(TOKEN);
    const p = pase();
    p.negocio.logoUrl = null;
    await assert.rejects(() => crear(sim).enlaceGuardar(p), { codigo: 'WAL-002' });
  });

  test('si Google rechaza el título invisible, usa el nombre del negocio', async () => {
    const sim = simulador(TOKEN);
    const titulos = [];
    const http = async (url, op = {}) => {
      if (!String(url).endsWith('/loyaltyClass')) return sim.http(url, op);
      titulos.push(JSON.parse(op.body).programName);
      const ok = titulos.length > 1;
      return { ok, status: ok ? 200 : 400, json: async () => ({}), text: async () => 'LoyaltyClass cannot be created without a program name.' };
    };
    await crearWalletGoogle({ emisor: EMISOR, cuenta, origenWeb: 'https://lealtad.darel.mx', http }).enlaceGuardar(pase());
    assert.deepEqual(titulos, ['\u200B', 'Café Luna']);
  });

  test('el título es el premio final del negocio', () => {
    const p = { ...pase(), logo: 'https://img.mx/logo.png' };
    p.negocio.premio = 'Café gratis';
    assert.equal(claseDe(EMISOR, p).programName, 'Gana: Café gratis');
  });

  test('un error de Google se traduce a WAL-003 sin filtrar su texto', async () => {
    const sim = simulador({ ...TOKEN, 'POST /walletobjects/v1/loyaltyClass': { status: 500 } });
    await assert.rejects(() => crear(sim).enlaceGuardar(pase()), { codigo: 'WAL-003' });
  });

  test('actualizar ignora un pase aún no guardado y manda aviso si se pide', async () => {
    const id = encodeURIComponent(`${EMISOR}.abcdef12-0000-0000-0000-000000000000`);
    const sinGuardar = simulador({ ...TOKEN, [`PATCH /walletobjects/v1/loyaltyObject/${id}`]: { status: 404 } });
    await crear(sinGuardar).actualizar(pase(), { titulo: 'x', cuerpo: 'y' });
    assert.ok(!sinGuardar.llamadas.some((l) => l.url.includes('addMessage')));

    const guardado = simulador({ ...TOKEN, [`PATCH /walletobjects/v1/loyaltyObject/${id}`]: { status: 200 }, [`POST /walletobjects/v1/loyaltyObject/${id}/addMessage`]: { status: 200 } });
    await crear(guardado).actualizar(pase(), { titulo: '¡Ganaste!', cuerpo: 'Galleta' });
    const aviso = guardado.llamadas.find((l) => l.url.includes('addMessage'));
    assert.equal(JSON.parse(aviso.cuerpo).message.messageType, 'TEXT_AND_NOTIFY');
  });

  test('sin credenciales el wallet está inactivo y responde WAL-001', async () => {
    const w = crearWalletGoogle({});
    assert.equal(w.activo, false);
    await assert.rejects(() => w.enlaceGuardar(pase()), { codigo: 'WAL-001' });
  });
});

test('los sellos van como símbolos bajo el título; titular y sellos arriba del QR', () => {
  const p = pase();
  p.negocio.icono = 'estrella';
  p.tarjeta.premios = [{ enSello: 5, descripcion: 'Café gratis' }];
  p.negocio.premio = 'Café gratis';
  const o = objetoDe(EMISOR, p);
  assert.equal(o.textModulesData.find((m) => m.id === 'sellos').body, '★ ★ ★ ○ 🎁');
  assert.equal(o.textModulesData.some((m) => m.id === 'proximo'), false); // un solo premio: ya está en el título
  assert.deepEqual(o.imageModulesData, []);
  assert.equal(o.heroImage, null);
  const c = claseDe(EMISOR, { ...p, logo: 'https://api.example/l.png' }).classTemplateInfo;
  assert.equal(c.cardBarcodeSectionDetails.firstTopDetail.fieldSelector.fields[0].fieldPath, 'object.accountName');
  assert.equal(c.cardBarcodeSectionDetails.secondTopDetail.fieldSelector.fields[0].fieldPath, 'object.loyaltyPoints.balance');
});
