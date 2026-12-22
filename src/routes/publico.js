// Rutas del cliente final. No usan sesión: su identidad se prueba con un código al correo.
import { z } from 'zod';
import { BusinessException } from '../errors.js';
import { consumirCodigo, enviarCodigo, suscripcionDe, versionVigente, vistaTarjeta } from '../lib/dominio.js';
import { cargarPase } from '../lib/wallet.js';
import { nuevoToken, sha256 } from '../security.js';
import { acepta, codigo, correo, EJEMPLO_TARJETA, obj, slug, texto } from './campos.js';

const tag = 'Cliente';
const acceso = 'publico';
// Más holgado que el de los dueños: muchos clientes comparten el Wi-Fi del local.
const limite = { maximo: 30, soloFallos: false };
const ENVIADO = { mensaje: 'Si el correo es válido, te enviamos un código' };

async function negocioPublico(db, valor) {
  const n = await db.una(
    `SELECT n.id, n.nombre, n.slug, n.giro, n.logo_url AS "logoUrl", p.nombre AS programa, p.color_fondo AS "colorFondo",
            p.color_texto AS "colorTexto", p.icono, p.enlaces
       FROM negocios n JOIN programas p ON p.negocio_id = n.id WHERE n.slug = $1 AND n.estado = 'activo'`,
    [valor],
  );
  if (!n) throw new BusinessException('NEG-001');
  return n;
}

// Lo que el paquete ya no incluye deja de mostrarse, sin borrar la configuración.
async function aspecto(db, negocio) {
  const { funciones } = await suscripcionDe(db, negocio.id);
  const { id, icono, enlaces, ...resto } = negocio;
  return {
    ...resto,
    icono: funciones.includes('iconos.catalogo') ? icono : 'circulo',
    enlaces: funciones.includes('enlaces') ? enlaces : {},
    marcaDarel: !funciones.includes('sin_marca'),
  };
}

const EJEMPLO_NEGOCIO = {
  nombre: 'Café Luna', slug: 'cafe-luna', giro: 'Cafetería', programa: 'Café Luna', colorFondo: '#303b65',
  colorTexto: '#ffffff', icono: 'cafe', enlaces: {}, marcaDarel: true,
};

export default [
  {
    metodo: 'get', ruta: '/api/publico/negocios/:slug', tag, acceso,
    resumen: 'Página pública de un negocio', descripcion: 'Lo que ve el cliente antes de registrarse: diseño y premios.',
    params: slug,
    errores: ['NEG-001', 'PROG-001'],
    ejemplo: { negocio: EJEMPLO_NEGOCIO, sellosTotal: 5, premios: [{ enSello: 5, descripcion: 'Café gratis' }] },
    async manejar({ db, params }) {
      const n = await negocioPublico(db, params.slug);
      const v = await versionVigente(db, n.id);
      if (!v) throw new BusinessException('PROG-001');
      return { negocio: await aspecto(db, n), sellosTotal: v.sellosTotal, premios: v.premios };
    },
  },
  {
    metodo: 'post', ruta: '/api/publico/negocios/:slug/registro', tag, acceso, estado: 202, limite,
    resumen: 'Registrarse o recuperar la tarjeta (paso 1)',
    descripcion: 'Envía un código al correo. Sirve igual para una tarjeta nueva que para recuperar la existente, sin revelar si el correo ya estaba registrado.',
    params: slug,
    body: obj({ nombre: texto(80), correo, cumpleanos: z.iso.date().optional(), aceptaAviso: acepta }),
    errores: ['NEG-001', 'PROG-001'],
    ejemplo: ENVIADO,
    async manejar({ db, mail, params, body }) {
      const n = await negocioPublico(db, params.slug);
      if (!(await versionVigente(db, n.id))) throw new BusinessException('PROG-001');
      await enviarCodigo({ db, mail }, {
        correo: body.correo, proposito: 'cliente', negocioId: n.id, asunto: `Tu tarjeta de ${n.nombre}`,
        datos: { nombre: body.nombre, cumpleanos: body.cumpleanos ?? null },
      });
      return ENVIADO;
    },
  },
  {
    metodo: 'post', ruta: '/api/publico/negocios/:slug/verificar', tag, acceso, limite,
    resumen: 'Confirmar código y obtener la tarjeta (paso 2)',
    descripcion: 'Devuelve `acceso` (enlace privado de la tarjeta, invalida el anterior) y `tarjeta.qr`, que es lo que se muestra al personal.',
    params: slug,
    body: obj({ correo, codigo }),
    errores: ['NEG-001', 'AUT-005', 'NEG-003', 'PLAN-003'],
    ejemplo: { acceso: 'token-privado', tarjeta: { ...EJEMPLO_TARJETA, qr: 'contenido-del-qr' } },
    async manejar({ db, params, body }) {
      const n = await negocioPublico(db, params.slug);
      const { datos } = await consumirCodigo(db, { ...body, proposito: 'cliente', negocioId: n.id });
      const token = nuevoToken();
      const version = await versionVigente(db, n.id);
      const suscripcion = await suscripcionDe(db, n.id);
      const tarjeta = await db.tx(null, async (t) => {
        await t.query('SELECT 1 FROM negocios WHERE id = $1 FOR UPDATE', [n.id]);
        const cliente =
          (await t.una('SELECT id FROM clientes WHERE correo = $1', [body.correo])) ??
          (await t.una('INSERT INTO clientes (correo, cumpleanos) VALUES ($1, $2) RETURNING id', [body.correo, datos.cumpleanos]));
        const actual = await t.una(
          'UPDATE tarjetas SET acceso_hash = $3 WHERE negocio_id = $1 AND cliente_id = $2 RETURNING id, qr_token',
          [n.id, cliente.id, sha256(token)],
        );
        if (actual) return actual;
        if (!suscripcion.vigente) throw new BusinessException('NEG-003');
        const { total } = await t.una('SELECT count(*)::int AS total FROM tarjetas WHERE negocio_id = $1 AND activa', [n.id]);
        if (suscripcion.maxClientes && total >= suscripcion.maxClientes) throw new BusinessException('PLAN-003');
        return t.una(
          `INSERT INTO tarjetas (negocio_id, cliente_id, version_id, nombre, qr_token, acceso_hash)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, qr_token`,
          [n.id, cliente.id, version.id, datos.nombre, nuevoToken(24), sha256(token)],
        );
      });
      return { acceso: token, tarjeta: { ...(await vistaTarjeta(db, tarjeta.id)), qr: tarjeta.qr_token } };
    },
  },
  {
    metodo: 'get', ruta: '/api/publico/tarjetas/:acceso', tag, acceso,
    resumen: 'Ver mi tarjeta en la web', descripcion: 'Respaldo para quien no usa wallet. `acceso` es el enlace privado que se entregó al verificar.',
    params: obj({ acceso: z.string().regex(/^[\w-]{20,64}$/) }),
    errores: ['TAR-001'],
    ejemplo: { negocio: EJEMPLO_NEGOCIO, ...EJEMPLO_TARJETA, qr: 'contenido-del-qr' },
    async manejar({ db, params }) {
      const t = await db.una(
        `SELECT t.id, t.qr_token, n.slug FROM tarjetas t JOIN negocios n ON n.id = t.negocio_id
          WHERE t.acceso_hash = $1 AND t.activa AND n.estado = 'activo'`,
        [sha256(params.acceso)],
      );
      if (!t) throw new BusinessException('TAR-001');
      return { negocio: await aspecto(db, await negocioPublico(db, t.slug)), ...(await vistaTarjeta(db, t.id)), qr: t.qr_token };
    },
  },
  {
    metodo: 'post', ruta: '/api/publico/tarjetas/:acceso/wallet/google', tag, acceso, limite,
    resumen: 'Agregar mi tarjeta a Google Wallet',
    descripcion: 'Prepara el pase y devuelve el enlace "Agregar a Google Wallet". El pase muestra el nombre del titular, los sellos, los premios y el QR. Después se actualiza solo con cada sello o canje.',
    params: obj({ acceso: z.string().regex(/^[\w-]{20,64}$/) }),
    errores: ['TAR-001', 'WAL-001', 'WAL-002', 'WAL-003'],
    ejemplo: { url: 'https://pay.google.com/gp/v/save/eyJ...' },
    async manejar({ db, params, wallet }) {
      const t = await db.una(
        `SELECT t.id FROM tarjetas t JOIN negocios n ON n.id = t.negocio_id
          WHERE t.acceso_hash = $1 AND t.activa AND n.estado = 'activo'`,
        [sha256(params.acceso)],
      );
      if (!t) throw new BusinessException('TAR-001');
      const url = await wallet.google.enlaceGuardar(await cargarPase(db, t.id));
      await db.query(
        `INSERT INTO pases_wallet (tarjeta_id, plataforma) VALUES ($1, 'google') ON CONFLICT DO NOTHING`,
        [t.id],
      );
      return { url };
    },
  },
  {
    metodo: 'post', ruta: '/api/publico/baja/codigo', tag, acceso, estado: 202, limite,
    resumen: 'Pedir código para darme de baja', descripcion: 'Responde igual exista o no el correo.',
    body: obj({ correo }),
    ejemplo: ENVIADO,
    async manejar({ db, mail, body }) {
      if (await db.una('SELECT 1 FROM clientes WHERE correo = $1', [body.correo])) {
        await enviarCodigo({ db, mail }, { correo: body.correo, proposito: 'baja', asunto: 'Confirma tu baja' });
      }
      return ENVIADO;
    },
  },
  {
    metodo: 'post', ruta: '/api/publico/baja', tag, acceso, limite,
    resumen: 'Darme de baja',
    descripcion: '`alcance: "negocio"` borra mis datos de un negocio (requiere `slug`); `"todo"` borra mi cuenta y todas mis tarjetas. Los totales del negocio se conservan sin datos que me identifiquen. No se puede revertir.',
    body: obj({ correo, codigo, alcance: z.enum(['negocio', 'todo']), slug: slug.shape.slug.optional() })
      .refine((b) => b.alcance === 'todo' || b.slug, { message: 'Indica el negocio', path: ['slug'] }),
    errores: ['AUT-005'],
    ejemplo: { mensaje: 'Tus datos se borraron' },
    async manejar({ db, body }) {
      await consumirCodigo(db, { correo: body.correo, codigo: body.codigo, proposito: 'baja' });
      await db.tx(null, async (t) => {
        const c = await t.una('SELECT id FROM clientes WHERE correo = $1 FOR UPDATE', [body.correo]);
        if (!c) return;
        const slugElegido = body.alcance === 'todo' ? null : body.slug;
        await t.query(
          `UPDATE tarjetas SET cliente_id = NULL, nombre = NULL, acceso_hash = NULL, activa = false,
                  qr_token = gen_random_uuid()::text
            WHERE cliente_id = $1 AND ($2::text IS NULL OR negocio_id = (SELECT id FROM negocios WHERE slug = $2))`,
          [c.id, slugElegido],
        );
        await t.query('DELETE FROM clientes WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM tarjetas WHERE cliente_id = $1)', [c.id]);
        await t.query(`DELETE FROM codigos_verificacion WHERE correo = $1 AND proposito IN ('cliente', 'baja')`, [body.correo]);
      });
      return { mensaje: 'Tus datos se borraron' };
    },
  },
];
