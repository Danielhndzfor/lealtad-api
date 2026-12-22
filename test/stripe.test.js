// El cobro con Stripe sin red: la firma del webhook se verifica con la librería real y
// la base de datos es una temporal que la prueba crea y borra (solo si defines TEST_DB_PORT).
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import Stripe from 'stripe';
import { crearStripe, prueba, webhookStripe } from '../src/lib/stripe.js';

const SECRETO = 'whsec_prueba';
const cfg = { secretKey: 'sk_test_x', webhookSecret: SECRETO, precios: { inicial: 'price_i', crece: 'price_c', pro: 'price_p' } };
const firmador = new Stripe('sk_test_x');
const enviar = (stripe, db, cuerpo, firma) => new Promise((resolve) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json() { resolve(this.code); return this; }, end() { resolve(this.code); return this; } };
  webhookStripe({ db, stripe })({ body: Buffer.from(cuerpo), get: () => firma }, res);
});
const firmar = (cuerpo) => firmador.webhooks.generateTestHeaderString({ payload: cuerpo, secret: SECRETO });

describe('Stripe (sin base de datos)', () => {
  test('sin configuración responde PAG-001', async () => {
    await assert.rejects(() => crearStripe(null).checkout({}), { codigo: 'PAG-001' });
  });

  test('traduce el precio al paquete y rechaza una firma falsa', async () => {
    const stripe = crearStripe(cfg);
    assert.equal(stripe.paqueteDe('price_p'), 'pro');
    assert.equal(stripe.paqueteDe('price_otro'), null);
    assert.equal(await enviar(stripe, null, '{"id":"evt_1"}', 't=1,v1=falsa'), 400);
  });

  test('la prueba gratis solo se respeta si quedan más de 2 días', () => {
    const hoy = Date.UTC(2026, 11, 21, 12);
    assert.ok(prueba({ esPrueba: true, vigente: true, venceEn: '2026-12-30' }, hoy));
    assert.equal(prueba({ esPrueba: true, vigente: true, venceEn: '2026-12-22' }, hoy), null);
    assert.equal(prueba({ esPrueba: false, vigente: true, venceEn: '2027-01-30' }, hoy), null);
    assert.equal(prueba({ esPrueba: true, vigente: false, venceEn: '2026-12-01' }, hoy), null);
  });
});

describe('Stripe contra PostgreSQL', { skip: !process.env.TEST_DB_PORT && 'define TEST_DB_PORT' }, () => {
  const base = { host: '127.0.0.1', port: Number(process.env.TEST_DB_PORT), user: 'postgres', password: process.env.TEST_DB_PASSWORD ?? '' };
  const NOMBRE = `lealtad_stripe_${process.pid}`;
  let db, stripe, negocioId;

  const sub = (extra) => ({
    id: 'sub_1', customer: 'cus_1', status: 'active',
    items: { data: [{ price: { id: 'price_c' }, current_period_end: Math.floor(Date.UTC(2027, 0, 20, 12) / 1000) }] }, ...extra,
  });
  const evento = (id, type, object) => JSON.stringify({ id, type, data: { object: object } });
  const mandar = (id, type, object) => { const c = evento(id, type, object); return enviar(stripe, db, c, firmar(c)); };
  const filas = () => db.query(
    `SELECT k.codigo, s.vence_en, s.es_prueba FROM suscripciones s JOIN paquetes k ON k.id = s.paquete_id WHERE s.negocio_id = $1 ORDER BY s.secuencia`,
    [negocioId],
  ).then((r) => r.rows);

  before(async () => {
    const admin = new pg.Client({ ...base, database: 'postgres' });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${NOMBRE}`);
    await admin.end();
    const { crearDb } = await import('../src/db.js');
    db = crearDb({ ...base, database: NOMBRE });
    await db.migrar();
    stripe = crearStripe(cfg);
    negocioId = (await db.una(`INSERT INTO negocios (nombre, slug, giro, stripe_customer_id) VALUES ('Café Luna', 'cafe-luna', 'Cafetería', 'cus_1') RETURNING id`)).id;
  });

  after(async () => {
    await db?.end();
    const admin = new pg.Client({ ...base, database: 'postgres' });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${NOMBRE}`);
    await admin.end();
  });

  test('una prueba de Stripe queda como prueba hasta su fin', async () => {
    const fin = Math.floor(Date.UTC(2027, 0, 5, 12) / 1000);
    assert.equal(await mandar('evt_1', 'customer.subscription.created', sub({ status: 'trialing', trial_end: fin })), 200);
    assert.deepEqual((await filas()).map((f) => [f.codigo, f.vence_en, f.es_prueba]), [['crece', '2027-01-05', true]]);
  });

  test('el mismo evento repetido no duplica nada', async () => {
    const fin = Math.floor(Date.UTC(2027, 0, 5, 12) / 1000);
    assert.equal(await mandar('evt_1', 'customer.subscription.created', sub({ status: 'trialing', trial_end: fin })), 200);
    assert.equal((await filas()).length, 1);
  });

  test('al pagar, la vigencia pasa al fin del periodo y no es prueba', async () => {
    assert.equal(await mandar('evt_2', 'customer.subscription.updated', sub()), 200);
    assert.deepEqual((await filas()).at(-1), { codigo: 'crece', vence_en: '2027-01-20', es_prueba: false });
  });

  test('el mismo estado con otro evento no agrega filas', async () => {
    assert.equal(await mandar('evt_3', 'customer.subscription.updated', sub()), 200);
    assert.equal((await filas()).length, 2);
  });

  test('un cambio de paquete agrega la fila nueva', async () => {
    const pro = sub({ items: { data: [{ price: { id: 'price_p' }, current_period_end: Math.floor(Date.UTC(2027, 0, 20, 12) / 1000) }] } });
    assert.equal(await mandar('evt_4', 'customer.subscription.updated', pro), 200);
    assert.equal((await filas()).at(-1).codigo, 'pro');
  });

  test('un pago atrasado no extiende la vigencia', async () => {
    const antes = (await filas()).length;
    const vencida = sub({ status: 'past_due', items: { data: [{ price: { id: 'price_p' }, current_period_end: Math.floor(Date.UTC(2027, 5, 1) / 1000) }] } });
    assert.equal(await mandar('evt_5', 'customer.subscription.updated', vencida), 200);
    assert.equal((await filas()).length, antes);
  });
});
