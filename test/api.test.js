// Recorrido completo contra PostgreSQL real. Se omite si no hay TEST_DB_PORT.
// Solo usa una base cuyo nombre termina en _test: la vacía al empezar.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, describe, test } from 'node:test';

const activo = Boolean(process.env.TEST_DB_PORT);
if (activo) {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: '', // nunca vaciar una base real por un DATABASE_URL heredado
    DB_HOST: '127.0.0.1',
    DB_PORT: process.env.TEST_DB_PORT,
    DB_USER: 'postgres',
    DB_PASSWORD: process.env.TEST_DB_PASSWORD ?? '',
    DB_NAME: 'lealtad_test',
    APP_SECRET: 'secreto-solo-para-pruebas-0123456789abcdef',
    CORS_ORIGIN: 'http://localhost:5173',
    DOCS_ENABLED: 'true',
  });
}

describe('API de lealtad', { skip: !activo && 'define TEST_DB_PORT' }, () => {
  let base, server, db;
  const correos = [];
  const codigo = (para) => correos.findLast((c) => c.to === para && /\b\d{6}\b/.test(c.text)).text.match(/\b\d{6}\b/)[0];

  async function api(method, path, { token, body, headers = {} } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(token && { authorization: `Bearer ${token}` }),
        ...headers,
      },
      body: typeof body === 'string' ? body : body && JSON.stringify(body),
    });
    const texto = await res.text();
    const tipo = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, body: tipo.includes('json') ? JSON.parse(texto) : texto };
  }
  const error = (res) => [res.status, res.body.error?.codigo];
  const operacion = () => crypto.randomUUID();

  const persona = { nombres: 'Luis', apellidos: 'Pérez', telefono: '4421234567', fechaNacimiento: '1990-05-01', password: 'Clave-segura-123' };

  async function crearDueno(correo, nombreNegocio) {
    const r = await api('POST', '/api/auth/registro', { body: { ...persona, correo, negocio: { nombre: nombreNegocio, giro: 'Cafetería' }, aceptaAviso: true } });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    await api('POST', '/api/auth/verificar-correo', { body: { correo, codigo: codigo(correo) } });
    const l = await api('POST', '/api/auth/login', { body: { correo, password: persona.password, cliente: 'app' } });
    assert.equal(l.status, 200, JSON.stringify(l.body));
    const yo = await api('GET', '/api/auth/yo', { token: l.body.token });
    return { token: l.body.token, slug: yo.body.negocio.slug, yo: yo.body };
  }

  async function registrarCliente(slug, correo, nombre = 'Ana') {
    await api('POST', `/api/publico/negocios/${slug}/registro`, { body: { nombre, correo, aceptaAviso: true } });
    return api('POST', `/api/publico/negocios/${slug}/verificar`, { body: { correo, codigo: codigo(correo) } });
  }

  let a, b, tarjetaId, qr, acceso;

  before(async () => {
    const { crearDb } = await import('../src/db.js');
    const { createApp } = await import('../src/app.js');
    const { config } = await import('../src/config.js');
    assert.match(config.db.database, /_test$/);
    db = crearDb(config.db);
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await db.migrar();
    const mail = { enviar: async (m) => void correos.push(m) };
    server = createApp({ db, mail, limites: false }).listen(0);
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    server?.close();
    await db?.end();
  });

  test('salud, documentación y rutas desconocidas', async () => {
    assert.equal((await api('GET', '/health/db')).status, 200);
    assert.deepEqual(error(await api('GET', '/nada')), [404, 'GEN-003']);
    const doc = await api('GET', '/openapi.json');
    for (const [ruta, metodos] of Object.entries(doc.body.paths)) {
      for (const [metodo, op] of Object.entries(metodos)) {
        assert.ok(op.summary && op.description && op.responses, `${metodo} ${ruta} sin documentar`);
      }
    }
    assert.equal((await api('GET', '/docs/')).status, 200);
  });

  test('registro de dueño: valida, exige verificar y da permisos', async () => {
    const malo = await api('POST', '/api/auth/registro', { body: { ...persona, correo: 'no-es-correo' } });
    assert.deepEqual(error(malo), [400, 'GEN-001']);
    const extra = await api('POST', '/api/auth/login', { body: { correo: 'x@example.com', password: 'x', rol: 'admin' } });
    assert.deepEqual(error(extra), [400, 'GEN-001']);
    assert.deepEqual(error(await api('POST', '/api/auth/login', { body: '{mal' })), [400, 'GEN-002']);

    a = await crearDueno('a@example.com', 'Café Luna');
    b = await crearDueno('b@example.com', 'Barbería Norte');
    assert.equal(a.yo.rol, 'dueno');
    assert.ok(a.yo.permisos.includes('programa.editar'));
    assert.ok(!a.yo.permisos.includes('admin.negocios'));
    assert.equal(a.yo.suscripcion.paquete, 'crece');
    assert.deepEqual(error(await api('GET', '/api/admin/negocios', { token: a.token })), [403, 'AUT-003']);
    assert.deepEqual(error(await api('GET', '/api/negocio')), [401, 'AUT-001']);
  });

  test('el login falla igual con correo inexistente o contraseña mala', async () => {
    const r1 = await api('POST', '/api/auth/login', { body: { correo: 'a@example.com', password: 'otra-clave-123' } });
    const r2 = await api('POST', '/api/auth/login', { body: { correo: "' OR 1=1 --@x.com", password: 'otra-clave-123' } });
    const r3 = await api('POST', '/api/auth/login', { body: { correo: 'nadie@example.com', password: 'otra-clave-123' } });
    assert.deepEqual(error(r1), [401, 'AUT-002']);
    assert.equal(r2.status, 400);
    assert.deepEqual(error(r3), [401, 'AUT-002']);
  });

  test('programa: publica versión y respeta funciones del paquete', async () => {
    const noIncluido = await api('PUT', '/api/negocio/programa', { token: a.token, body: { diasDobles: [2] } });
    assert.deepEqual(error(noIncluido), [403, 'PLAN-001']);
    const enlaceMalo = await api('PUT', '/api/negocio/programa', { token: a.token, body: { enlaces: { instagram: 'javascript:alert(1)' } } });
    assert.deepEqual(error(enlaceMalo), [400, 'GEN-001']);
    const sinPublicar = await api('POST', `/api/publico/negocios/${a.slug}/registro`, { body: { nombre: 'Ana', correo: 'ana@example.com', aceptaAviso: true } });
    assert.deepEqual(error(sinPublicar), [409, 'PROG-001']);
    const once_ = await api('POST', '/api/negocio/programa/publicar', { token: a.token, body: { sellosTotal: 11, premios: [{ enSello: 1, descripcion: 'x' }] } });
    assert.deepEqual(error(once_), [400, 'GEN-001']);
    for (const d of [a, b]) {
      const ok = await api('POST', '/api/negocio/programa/publicar', { token: d.token, body: { sellosTotal: 5, premios: [{ enSello: 3, descripcion: 'Galleta' }, { enSello: 5, descripcion: 'Café' }] } });
      assert.equal(ok.status, 201, JSON.stringify(ok.body));
    }
  });

  test('el cliente se registra con código y puede estar en dos negocios', async () => {
    const r = await registrarCliente(a.slug, 'ana@example.com');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    ({ acceso } = r.body);
    qr = r.body.tarjeta.qr;
    tarjetaId = r.body.tarjeta.id;
    const otra = await registrarCliente(b.slug, 'ana@example.com', 'Anita');
    assert.equal(otra.status, 200);
    const lista = await api('GET', '/api/negocio/clientes', { token: a.token });
    assert.deepEqual(lista.body.clientes.map((c) => c.nombre), ['Ana']);
    const vista = await api('GET', `/api/publico/tarjetas/${acceso}`);
    assert.equal(vista.body.sellos, 0);
    const malo = await api('POST', `/api/publico/negocios/${a.slug}/verificar`, { body: { correo: 'ana@example.com', codigo: '000000' } });
    assert.deepEqual(error(malo), [400, 'AUT-005']);
  });

  test('un negocio no puede ver ni sellar tarjetas de otro', async () => {
    assert.deepEqual(error(await api('POST', '/api/escaner/pase', { token: b.token, body: { qr } })), [404, 'TAR-001']);
    assert.deepEqual(error(await api('GET', `/api/escaner/tarjetas/${tarjetaId}`, { token: b.token })), [404, 'TAR-001']);
    const sello = await api('POST', `/api/escaner/tarjetas/${tarjetaId}/sellos`, { token: b.token, body: { operacionId: operacion() } });
    assert.deepEqual(error(sello), [404, 'TAR-001']);
  });

  test('sellos: bienvenida, repetición, aviso reciente, premios, canje y deshacer', async () => {
    await api('PUT', '/api/negocio/programa', { token: a.token, body: { bienvenida: true } });
    const sellar = (extra = {}) => api('POST', `/api/escaner/tarjetas/${tarjetaId}/sellos`, { token: a.token, body: { operacionId: operacion(), ...extra } });

    const id = operacion();
    const primero = await sellar({ operacionId: id });
    assert.deepEqual([primero.status, primero.body.tarjeta.sellos], [201, 2]);
    const repetido = await sellar({ operacionId: id });
    assert.deepEqual([repetido.body.repetido, repetido.body.tarjeta.sellos], [true, 2]);
    assert.deepEqual(error(await sellar()), [409, 'TAR-002']);

    const tercero = await sellar({ confirmar: true });
    assert.deepEqual(tercero.body.premiosGanados, ['Galleta']);
    const premio = tercero.body.tarjeta.premiosPendientes[0];

    const deshecho = await api('POST', `/api/escaner/movimientos/${tercero.body.movimientoId}/deshacer`, { token: a.token });
    assert.deepEqual([deshecho.body.tarjeta.sellos, deshecho.body.tarjeta.premiosPendientes], [2, []]);
    assert.deepEqual(error(await api('POST', `/api/escaner/premios/${premio.id}/canjear`, { token: a.token, body: { operacionId: operacion() } })), [404, 'TAR-003']);

    const otra = await sellar({ confirmar: true });
    const ganado = otra.body.tarjeta.premiosPendientes[0];
    const canje = await api('POST', `/api/escaner/premios/${ganado.id}/canjear`, { token: a.token, body: { operacionId: operacion() } });
    assert.deepEqual([canje.status, canje.body.tarjeta.premiosPendientes], [201, []]);
    assert.deepEqual(error(await api('POST', `/api/escaner/premios/${ganado.id}/canjear`, { token: a.token, body: { operacionId: operacion() } })), [409, 'TAR-004']);
    assert.deepEqual(error(await api('POST', `/api/escaner/movimientos/${otra.body.movimientoId}/deshacer`, { token: a.token })), [409, 'TAR-005']);

    await sellar({ confirmar: true });
    const completa = await sellar({ confirmar: true });
    assert.deepEqual([completa.body.tarjeta.sellos, completa.body.tarjeta.completadas], [0, 1]);
  });

  test('dos sellos simultáneos con la misma operación cuentan una vez', async () => {
    const id = operacion();
    const body = { operacionId: id, confirmar: true };
    const rs = await Promise.all([1, 2, 3].map(() => api('POST', `/api/escaner/tarjetas/${tarjetaId}/sellos`, { token: a.token, body })));
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 200, 201]);
    const t = await api('GET', `/api/escaner/tarjetas/${tarjetaId}`, { token: a.token });
    assert.equal(t.body.tarjeta.sellos, 1);
  });

  test('la búsqueda no permite inyección y el panel cuenta', async () => {
    const q = encodeURIComponent("'; DROP TABLE tarjetas; --");
    assert.deepEqual((await api('GET', `/api/escaner/tarjetas?q=${q}`, { token: a.token })).body.tarjetas, []);
    assert.deepEqual((await api('GET', '/api/escaner/tarjetas?q=%25%25', { token: a.token })).body.tarjetas, []);
    assert.equal((await api('GET', '/api/escaner/tarjetas?q=ana', { token: a.token })).body.tarjetas.length, 1);
    const panel = await api('GET', '/api/negocio/panel', { token: a.token });
    assert.equal(panel.body.semanas.at(-1).canjes, 1);
    assert.equal((await api('GET', '/api/escaner/historial', { token: a.token })).status, 200);
  });

  test('personal: entra con invitación, solo usa el escáner y se le puede quitar', async () => {
    const inv = await api('POST', '/api/negocio/equipo/invitaciones', { token: a.token, body: { correo: 'marta@example.com' } });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    const ok = await api('POST', '/api/auth/invitacion/aceptar', { body: { ...persona, correo: 'marta@example.com', codigo: codigo('marta@example.com'), aceptaAviso: true } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const l = await api('POST', '/api/auth/login', { body: { correo: 'marta@example.com', password: persona.password, cliente: 'app' } });
    assert.deepEqual(error(await api('GET', '/api/negocio/clientes', { token: l.body.token })), [403, 'AUT-003']);
    assert.equal((await api('GET', '/api/escaner/historial', { token: l.body.token })).status, 200);
    const equipo = await api('GET', '/api/negocio/equipo', { token: a.token });
    const marta = equipo.body.miembros.find((m) => m.correo === 'marta@example.com');
    assert.equal((await api('DELETE', `/api/negocio/equipo/${marta.id}`, { token: a.token })).status, 200);
    assert.deepEqual(error(await api('GET', '/api/escaner/historial', { token: l.body.token })), [401, 'AUT-001']);
  });

  test('cookie web: httpOnly y rechaza orígenes ajenos al escribir', async () => {
    const l = await api('POST', '/api/auth/login', { body: { correo: 'a@example.com', password: persona.password } });
    const cookie = l.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.equal(l.body.token, undefined);
    const sid = cookie.split(';')[0];
    assert.equal((await api('GET', '/api/auth/yo', { headers: { cookie: sid } })).status, 200);
    const ajeno = await api('POST', '/api/auth/logout', { headers: { cookie: sid, origin: 'https://malo.example' } });
    assert.deepEqual(error(ajeno), [403, 'AUT-006']);
    assert.equal((await api('POST', '/api/auth/logout', { headers: { cookie: sid } })).status, 200);
    assert.deepEqual(error(await api('GET', '/api/auth/yo', { headers: { cookie: sid } })), [401, 'AUT-001']);
  });

  test('recuperar contraseña cierra las sesiones anteriores', async () => {
    await api('POST', '/api/auth/recuperar', { body: { correo: 'b@example.com' } });
    const r = await api('POST', '/api/auth/restablecer', { body: { correo: 'b@example.com', codigo: codigo('b@example.com'), password: 'Nueva-clave-456' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(error(await api('GET', '/api/auth/yo', { token: b.token })), [401, 'AUT-001']);
  });

  test('admin: asigna suscripción, suspende y ve la bitácora sin datos personales', async () => {
    await db.query(`UPDATE usuarios SET rol_plataforma_id = (SELECT id FROM roles WHERE codigo = 'admin') WHERE correo = 'a@example.com'`);
    const l = await api('POST', '/api/auth/login', { body: { correo: 'a@example.com', password: persona.password, cliente: 'app' } });
    const token = l.body.token;
    const negocios = await api('GET', '/api/admin/negocios', { token });
    const luna = negocios.body.negocios.find((n) => n.slug === a.slug);
    const vencida = await api('PUT', `/api/admin/negocios/${luna.id}/suscripcion`, { token, body: { paquete: 'pro', venceEn: '2020-01-01' } });
    assert.equal(vencida.status, 201, JSON.stringify(vencida.body));
    const sello = await api('POST', `/api/escaner/tarjetas/${tarjetaId}/sellos`, { token: a.token, body: { operacionId: operacion(), confirmar: true } });
    assert.deepEqual(error(sello), [402, 'NEG-003']);
    await api('PATCH', `/api/admin/negocios/${luna.id}`, { token, body: { estado: 'suspendido' } });
    assert.deepEqual(error(await api('GET', '/api/negocio', { token: a.token })), [403, 'NEG-002']);
    assert.equal((await api('GET', '/api/admin/paquetes', { token })).body.paquetes.length, 3);
    assert.equal((await api('PUT', '/api/admin/paquetes/inicial', { token, body: { precioCentavos: 15900 } })).status, 200);
    const bit = await api('GET', '/api/admin/bitacora', { token });
    const texto = JSON.stringify(bit.body);
    assert.ok(bit.body.registros.length > 0);
    // Prueba: de 1 a 30 días, y nunca encima de un paquete pagado vigente.
    const prueba = (body) => api('POST', `/api/admin/negocios/${luna.id}/prueba`, { token, body });
    assert.deepEqual(error(await prueba({ paquete: 'pro', dias: 31 })), [400, 'GEN-001']);
    assert.deepEqual(error(await prueba({ paquete: 'pro', dias: 0 })), [400, 'GEN-001']);
    const dada = await prueba({ paquete: 'pro', dias: 30 });
    assert.equal(dada.status, 201, JSON.stringify(dada.body));
    const fila = await db.una(`SELECT es_prueba AS prueba, vence_en - current_date AS dias FROM suscripciones WHERE negocio_id = $1 ORDER BY secuencia DESC LIMIT 1`, [luna.id]);
    assert.deepEqual(fila, { prueba: true, dias: 30 });
    await api('PUT', `/api/admin/negocios/${luna.id}/suscripcion`, { token, body: { paquete: 'crece', venceEn: '2099-01-01' } });
    assert.deepEqual(error(await prueba({ paquete: 'pro', dias: 5 })), [409, 'PLAN-004']);
    for (const secreto of ['ana@example.com', 'a@example.com', 'hash_password', '4421234567', qr]) assert.ok(!texto.includes(secreto), secreto);
    await api('PATCH', `/api/admin/negocios/${luna.id}`, { token, body: { estado: 'activo' } });
  });

  test('borrar mis datos anonimiza las tarjetas y elimina al cliente', async () => {
    await api('POST', '/api/publico/baja/codigo', { body: { correo: 'ana@example.com' } });
    const r = await api('POST', '/api/publico/baja', { body: { correo: 'ana@example.com', codigo: codigo('ana@example.com'), alcance: 'todo' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await db.query('SELECT count(*)::int AS n FROM clientes')).rows[0].n, 0);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM tarjetas WHERE nombre IS NOT NULL OR acceso_hash IS NOT NULL')).rows[0].n, 0);
    assert.deepEqual(error(await api('GET', `/api/publico/tarjetas/${acceso}`)), [404, 'TAR-001']);
  });

  test('límite de solicitudes en el acceso', async () => {
    const { createApp } = await import('../src/app.js');
    const s = createApp({ db, mail: { enviar: async () => {} } }).listen(0);
    await once(s, 'listening');
    const url = `http://127.0.0.1:${s.address().port}/api/auth/login`;
    let ultimo;
    for (let i = 0; i < 12; i++) {
      ultimo = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ correo: 'z@example.com', password: 'incorrecta-123' }) });
    }
    assert.deepEqual([ultimo.status, (await ultimo.json()).error.codigo], [429, 'GEN-004']);
    s.close();
  });
});
