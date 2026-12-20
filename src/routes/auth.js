import { z } from 'zod';
import { config } from '../config.js';
import { BusinessException } from '../errors.js';
import { consumirCodigo, enviarCodigo, suscripcionDe } from '../lib/dominio.js';
import { COOKIE, hashPassword, nuevoToken, opcionesCookie, passwordValida, sha256 } from '../security.js';
import { acepta, codigo, correo, obj, password, persona, texto } from './campos.js';

const tag = 'Autenticación';
const estricto = { maximo: 10, soloFallos: false };
const PRUEBA_DIAS = 14;
const ENVIADO = { mensaje: 'Si el correo es válido, te enviamos un código' };

const aSlug = (nombre) =>
  nombre.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 55) || 'negocio';

async function insertarUsuario(t, correoNuevo, d) {
  return t.una(
    `INSERT INTO usuarios (nombres, apellidos, correo, telefono, fecha_nacimiento, hash_password, correo_verificado_en, acepto_en)
     VALUES ($1, $2, $3, $4, $5, $6, now(), now()) RETURNING id`,
    [d.nombres, d.apellidos, correoNuevo, d.telefono, d.fechaNacimiento, d.hash],
  );
}

export default [
  {
    metodo: 'post', ruta: '/api/auth/registro', tag, acceso: 'publico', estado: 202, limite: estricto,
    resumen: 'Registrar dueño y negocio (paso 1)',
    descripcion: 'Envía un código al correo. La cuenta y el negocio se crean hasta verificarlo, así nadie puede apartar un correo ajeno. La respuesta es igual exista o no la cuenta.',
    body: obj({ ...persona, correo, negocio: obj({ nombre: texto(80), giro: texto(60), direccion: texto(200).optional() }), aceptaAviso: acepta }),
    ejemplo: ENVIADO,
    async manejar({ body, db, mail }) {
      const { correo: para, password: clave, aceptaAviso, ...datos } = body;
      const hash = await hashPassword(clave);
      if (await db.una('SELECT 1 FROM usuarios WHERE correo = $1', [para])) {
        await mail.enviar({ to: para, subject: 'Ya tienes una cuenta', text: `Alguien intentó registrarse con tu correo. Si fuiste tú, inicia sesión o recupera tu contraseña en ${config.webUrl}` });
      } else {
        await enviarCodigo({ db, mail }, { correo: para, proposito: 'registro', datos: { ...datos, hash }, asunto: 'Confirma tu cuenta' });
      }
      return ENVIADO;
    },
  },
  {
    metodo: 'post', ruta: '/api/auth/verificar-correo', tag, acceso: 'publico', estado: 201, limite: estricto,
    resumen: 'Confirmar correo y crear la cuenta (paso 2)',
    descripcion: `Crea el usuario, su negocio y una prueba gratis de ${PRUEBA_DIAS} días con el paquete Crece. Después hay que iniciar sesión.`,
    body: obj({ correo, codigo }),
    errores: ['AUT-005', 'GEN-006'],
    ejemplo: { mensaje: 'Cuenta creada', negocio: { slug: 'cafe-luna' } },
    async manejar({ body, db }) {
      const { datos } = await consumirCodigo(db, { ...body, proposito: 'registro' });
      return db.tx(null, async (t) => {
        const usuario = await insertarUsuario(t, body.correo, datos);
        const base = aSlug(datos.negocio.nombre);
        const ocupado = await t.una('SELECT 1 FROM negocios WHERE slug = $1', [base]);
        const slug = ocupado ? `${base}-${nuevoToken(4).toLowerCase().replace(/[^a-z0-9]/g, '')}` : base;
        const negocio = await t.una(
          'INSERT INTO negocios (nombre, slug, giro, direccion) VALUES ($1, $2, $3, $4) RETURNING id, slug',
          [datos.negocio.nombre, slug, datos.negocio.giro, datos.negocio.direccion ?? null],
        );
        await t.query(
          `INSERT INTO miembros (usuario_id, negocio_id, rol_id) SELECT $1, $2, id FROM roles WHERE codigo = 'dueno'`,
          [usuario.id, negocio.id],
        );
        await t.query(
          `INSERT INTO suscripciones (negocio_id, paquete_id, vence_en, es_prueba)
           SELECT $1, id, current_date + $2::int, true FROM paquetes WHERE codigo = 'crece'`,
          [negocio.id, PRUEBA_DIAS],
        );
        await t.query('INSERT INTO programas (negocio_id, nombre) VALUES ($1, $2)', [negocio.id, datos.negocio.nombre.slice(0, 60)]);
        return { mensaje: 'Cuenta creada', negocio: { slug: negocio.slug } };
      });
    },
  },
  {
    metodo: 'post', ruta: '/api/auth/login', tag, acceso: 'publico', limite: { maximo: 10, soloFallos: true },
    resumen: 'Iniciar sesión',
    descripcion: 'Con `cliente: "app"` devuelve `token` (dura mientras se use; vence tras 90 días sin actividad). Con `cliente: "web"` pone la cookie de sesión (12 horas). El error es el mismo si el correo no existe o la contraseña no coincide.',
    body: obj({
      correo,
      password: z.string().min(1).max(72),
      cliente: z.enum(['web', 'app']).default('web'),
      negocioId: z.uuid().optional().describe('Solo si perteneces a varios negocios'),
      dispositivo: texto(200).optional().describe('Nombre del teléfono o navegador'),
    }),
    errores: ['AUT-002', 'AUT-003'],
    ejemplo: { token: 'solo-para-cliente-app', venceEn: '2027-03-14T16:00:00.000Z' },
    async manejar({ body, db, res }) {
      const u = await db.una(`SELECT id, hash_password, rol_plataforma_id FROM usuarios WHERE correo = $1 AND estado = 'activo'`, [body.correo]);
      if (!(await passwordValida(body.password, u?.hash_password))) throw new BusinessException('AUT-002');
      const miembro = await db.una(
        `SELECT m.negocio_id FROM miembros m JOIN negocios n ON n.id = m.negocio_id
          WHERE m.usuario_id = $1 AND m.activo AND n.estado <> 'baja' AND ($2::uuid IS NULL OR m.negocio_id = $2)
          ORDER BY m.creado_en LIMIT 1`,
        [u.id, body.negocioId ?? null],
      );
      if (!miembro && (body.negocioId || !u.rol_plataforma_id)) throw new BusinessException('AUT-003');

      const token = nuevoToken();
      const sesion = await db.tx(u.id, async (t) => {
        await t.query('UPDATE usuarios SET ultimo_acceso = now() WHERE id = $1', [u.id]);
        return t.una(
          `INSERT INTO sesiones (usuario_id, negocio_id, token_hash, cliente, dispositivo, vence_en)
           VALUES ($1, $2, $3, $4, $5, now() + $6::interval) RETURNING vence_en AS "venceEn"`,
          [u.id, miembro?.negocio_id ?? null, sha256(token), body.cliente, body.dispositivo ?? null, body.cliente === 'app' ? '90 days' : '12 hours'],
        );
      });
      if (body.cliente === 'app') return { token, ...sesion };
      res.cookie(COOKIE, token, { ...opcionesCookie(), expires: sesion.venceEn });
      return sesion;
    },
  },
  {
    metodo: 'post', ruta: '/api/auth/logout', tag, acceso: 'sesion',
    resumen: 'Cerrar sesión',
    descripcion: 'Revoca la sesión actual y borra la cookie.',
    ejemplo: { mensaje: 'Sesión cerrada' },
    async manejar({ sesion, db, res }) {
      await db.query('UPDATE sesiones SET revocada_en = now() WHERE id = $1', [sesion.id]);
      res.clearCookie(COOKIE, opcionesCookie());
      return { mensaje: 'Sesión cerrada' };
    },
  },
  {
    metodo: 'get', ruta: '/api/auth/yo', tag, acceso: 'sesion',
    resumen: 'Mi usuario, rol, permisos y paquete',
    descripcion: 'Con esto la web y la app arman sus menús: se muestra lo que permite el rol (`permisos`) y lo que incluye el paquete (`suscripcion.funciones`). La API lo valida de todos modos.',
    ejemplo: {
      usuario: { id: 'uuid', nombres: 'Luis', apellidos: 'Pérez', correo: 'luis@ejemplo.com' },
      negocio: { id: 'uuid', nombre: 'Café Luna', slug: 'cafe-luna', estado: 'activo' },
      rol: 'dueno',
      permisos: ['escaner.usar', 'programa.editar'],
      suscripcion: { paquete: 'crece', vigente: true, esPrueba: true, venceEn: '2026-12-28', funciones: ['bienvenida'] },
    },
    async manejar({ sesion, db }) {
      const usuario = await db.una(
        `SELECT id, nombres, apellidos, correo, telefono, fecha_nacimiento AS "fechaNacimiento" FROM usuarios WHERE id = $1`,
        [sesion.usuarioId],
      );
      const negocio = sesion.negocioId
        ? await db.una('SELECT id, nombre, slug, estado FROM negocios WHERE id = $1', [sesion.negocioId])
        : null;
      return {
        usuario,
        negocio,
        rol: sesion.rol,
        permisos: [...sesion.permisos].sort(),
        suscripcion: sesion.negocioId ? await suscripcionDe(db, sesion.negocioId) : null,
      };
    },
  },
  {
    metodo: 'post', ruta: '/api/auth/recuperar', tag, acceso: 'publico', estado: 202, limite: estricto,
    resumen: 'Pedir código para cambiar la contraseña',
    descripcion: 'Responde igual exista o no la cuenta.',
    body: obj({ correo }),
    ejemplo: ENVIADO,
    async manejar({ body, db, mail }) {
      if (await db.una('SELECT 1 FROM usuarios WHERE correo = $1', [body.correo])) {
        await enviarCodigo({ db, mail }, { correo: body.correo, proposito: 'recuperar', asunto: 'Cambia tu contraseña', minutos: 30 });
      }
      return ENVIADO;
    },
  },
  {
    metodo: 'post', ruta: '/api/auth/restablecer', tag, acceso: 'publico', limite: estricto,
    resumen: 'Cambiar la contraseña con el código',
    descripcion: 'Cierra todas las sesiones abiertas de la cuenta.',
    body: obj({ correo, codigo, password }),
    errores: ['AUT-005'],
    ejemplo: { mensaje: 'Contraseña actualizada' },
    async manejar({ body, db }) {
      await consumirCodigo(db, { ...body, proposito: 'recuperar' });
      const hash = await hashPassword(body.password);
      await db.tx(null, async (t) => {
        const u = await t.una('UPDATE usuarios SET hash_password = $2 WHERE correo = $1 RETURNING id', [body.correo, hash]);
        await t.query('UPDATE sesiones SET revocada_en = now() WHERE usuario_id = $1 AND revocada_en IS NULL', [u.id]);
      });
      return { mensaje: 'Contraseña actualizada' };
    },
  },
  {
    metodo: 'post', ruta: '/api/auth/invitacion/aceptar', tag, acceso: 'publico', estado: 201, limite: estricto,
    resumen: 'Aceptar invitación de personal',
    descripcion: 'Usa el código que llegó por correo. Si el correo ya tiene cuenta, la contraseña debe ser la actual y solo se agrega el negocio.',
    body: obj({ ...persona, correo, codigo, aceptaAviso: acepta }),
    errores: ['AUT-005', 'AUT-002'],
    ejemplo: { mensaje: 'Ya formas parte del equipo' },
    async manejar({ body, db }) {
      const { negocioId } = await consumirCodigo(db, { correo: body.correo, codigo: body.codigo, proposito: 'invitacion' });
      const existente = await db.una('SELECT id, hash_password FROM usuarios WHERE correo = $1', [body.correo]);
      if (existente && !(await passwordValida(body.password, existente.hash_password))) throw new BusinessException('AUT-002');
      const hash = existente ? null : await hashPassword(body.password);
      await db.tx(existente?.id ?? null, async (t) => {
        const usuario = existente ?? (await insertarUsuario(t, body.correo, { ...body, hash }));
        await t.query(
          `INSERT INTO miembros (usuario_id, negocio_id, rol_id) SELECT $1, $2, id FROM roles WHERE codigo = 'personal'
           ON CONFLICT (usuario_id, negocio_id) DO UPDATE SET activo = true`,
          [usuario.id, negocioId],
        );
      });
      return { mensaje: 'Ya formas parte del equipo' };
    },
  },
];
