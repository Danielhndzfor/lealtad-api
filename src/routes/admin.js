// Panel interno de darel.
import { z } from 'zod';
import { BusinessException } from '../errors.js';
import { suscripcionDe } from '../lib/dominio.js';
import { id, obj, texto } from './campos.js';

const tag = 'Admin darel';
const pagina = z.coerce.number().int().min(1).max(10_000).default(1);

const listarPaquetes = async (db) =>
  (await db.query(
    `SELECT k.codigo, k.nombre, k.precio_centavos AS "precioCentavos", k.max_personal AS "maxPersonal", k.max_clientes AS "maxClientes",
            coalesce(array_agg(p.codigo ORDER BY p.codigo) FILTER (WHERE p.codigo IS NOT NULL), '{}') AS funciones
       FROM paquetes k LEFT JOIN paquete_permisos pp ON pp.paquete_id = k.id LEFT JOIN permisos p ON p.id = pp.permiso_id
      GROUP BY k.id ORDER BY k.precio_centavos`,
  )).rows;

const EJEMPLO_PAQUETE = { codigo: 'crece', nombre: 'Crece', precioCentavos: 29900, maxPersonal: 5, maxClientes: 1000, funciones: ['bienvenida', 'enlaces'] };

export default [
  {
    metodo: 'get', ruta: '/api/admin/negocios', tag, acceso: 'admin.negocios',
    resumen: 'Listar negocios', descripcion: 'Con su dueño, paquete, vigencia y número de clientes. 50 por página.',
    query: obj({ pagina }),
    ejemplo: { negocios: [{ id: 'uuid', nombre: 'Café Luna', slug: 'cafe-luna', estado: 'activo', dueno: 'luis@ejemplo.com', paquete: 'crece', venceEn: '2026-12-28', clientes: 12 }] },
    async manejar({ db, query }) {
      const { rows } = await db.query(
        `SELECT n.id, n.nombre, n.slug, n.estado, u.correo AS dueno, s.codigo AS paquete, s.vence_en AS "venceEn",
                (SELECT count(*)::int FROM tarjetas t WHERE t.negocio_id = n.id AND t.activa) AS clientes
           FROM negocios n
           LEFT JOIN miembros m ON m.negocio_id = n.id AND m.rol_id = (SELECT id FROM roles WHERE codigo = 'dueno')
           LEFT JOIN usuarios u ON u.id = m.usuario_id
           LEFT JOIN LATERAL (SELECT k.codigo, s.vence_en FROM suscripciones s JOIN paquetes k ON k.id = s.paquete_id
                               WHERE s.negocio_id = n.id ORDER BY s.secuencia DESC LIMIT 1) s ON true
          ORDER BY n.creado_en DESC, n.id LIMIT 50 OFFSET $1`,
        [(query.pagina - 1) * 50],
      );
      return { negocios: rows };
    },
  },
  {
    metodo: 'patch', ruta: '/api/admin/negocios/:id', tag, acceso: 'admin.negocios',
    resumen: 'Activar, suspender o dar de baja un negocio',
    descripcion: '`suspendido` bloquea el acceso y es reversible. `baja` además desactiva sus tarjetas y avisa a sus clientes por correo.',
    params: id,
    body: obj({ estado: z.enum(['activo', 'suspendido', 'baja']) }),
    errores: ['NEG-001'],
    ejemplo: { mensaje: 'Negocio actualizado' },
    async manejar({ db, mail, sesion, params, body }) {
      const { nombre, avisar } = await db.tx(sesion.usuarioId, async (t) => {
        const n = await t.una('UPDATE negocios SET estado = $2 WHERE id = $1 RETURNING nombre', [params.id, body.estado]);
        if (!n) throw new BusinessException('NEG-001');
        if (body.estado !== 'baja') return { avisar: [] };
        const { rows } = await t.query(
          `UPDATE tarjetas t SET activa = false FROM clientes c WHERE c.id = t.cliente_id AND t.negocio_id = $1 AND t.activa RETURNING c.correo`,
          [params.id],
        );
        return { nombre: n.nombre, avisar: rows.map((r) => r.correo) };
      });
      for (const to of avisar) {
        await mail.enviar({ to, subject: `Tu tarjeta de ${nombre} dejó de estar activa`, text: `${nombre} ya no usa nuestro programa de lealtad.` });
      }
      return { mensaje: 'Negocio actualizado' };
    },
  },
  {
    metodo: 'put', ruta: '/api/admin/negocios/:id/suscripcion', tag, acceso: 'admin.negocios', estado: 201,
    resumen: 'Asignar paquete y vigencia', descripcion: 'El cobro es por fuera: aquí se registra hasta cuándo está pagado. Se conserva el historial.',
    params: id,
    body: obj({ paquete: texto(20), venceEn: z.iso.date(), esPrueba: z.boolean().default(false) }),
    errores: ['NEG-001'],
    ejemplo: { mensaje: 'Suscripción asignada' },
    async manejar({ db, sesion, params, body }) {
      await db.tx(sesion.usuarioId, async (t) => {
        const r = await t.query(
          `INSERT INTO suscripciones (negocio_id, paquete_id, vence_en, es_prueba)
           SELECT n.id, k.id, $3, $4 FROM negocios n, paquetes k WHERE n.id = $1 AND k.codigo = $2`,
          [params.id, body.paquete, body.venceEn, body.esPrueba],
        );
        if (!r.rowCount) throw new BusinessException('NEG-001');
      });
      return { mensaje: 'Suscripción asignada' };
    },
  },
  {
    metodo: 'post', ruta: '/api/admin/negocios/:id/prueba', tag, acceso: 'admin.negocios', estado: 201,
    resumen: 'Dar un periodo de prueba', descripcion: 'Activa un paquete de 1 a 30 días contados desde hoy. No se permite si hay un paquete pagado vigente.',
    params: id,
    body: obj({ paquete: texto(20), dias: z.int().min(1).max(30) }),
    errores: ['NEG-001', 'PLAN-004'],
    ejemplo: { mensaje: 'Prueba activada', venceEn: '2026-12-28' },
    async manejar({ db, sesion, params, body }) {
      return db.tx(sesion.usuarioId, async (t) => {
        const actual = await suscripcionDe(t, params.id);
        if (actual.vigente && !actual.esPrueba) throw new BusinessException('PLAN-004');
        const s = await t.una(
          `INSERT INTO suscripciones (negocio_id, paquete_id, vence_en, es_prueba)
           SELECT n.id, k.id, (now() AT TIME ZONE n.zona_horaria)::date + $3::int, true
             FROM negocios n, paquetes k WHERE n.id = $1 AND k.codigo = $2
           RETURNING vence_en AS "venceEn"`,
          [params.id, body.paquete, body.dias],
        );
        if (!s) throw new BusinessException('NEG-001');
        return { mensaje: 'Prueba activada', venceEn: s.venceEn };
      });
    },
  },
  {
    metodo: 'get', ruta: '/api/admin/paquetes', tag, acceso: 'admin.paquetes',
    resumen: 'Ver paquetes', descripcion: 'Precios, límites y funciones de cada paquete.',
    ejemplo: { paquetes: [EJEMPLO_PAQUETE] },
    manejar: async ({ db }) => ({ paquetes: await listarPaquetes(db) }),
  },
  {
    metodo: 'put', ruta: '/api/admin/paquetes/:codigo', tag, acceso: 'admin.paquetes',
    resumen: 'Editar un paquete', descripcion: 'Envía solo lo que cambia. `maxClientes: null` es sin límite. `funciones` reemplaza la lista completa.',
    params: obj({ codigo: texto(20) }),
    body: obj({
      nombre: texto(40).optional(),
      precioCentavos: z.int().min(0).max(10_000_000).optional(),
      maxPersonal: z.int().min(0).max(1000).optional(),
      maxClientes: z.int().min(1).max(10_000_000).nullable().optional(),
      funciones: z.array(texto(40)).max(30).optional(),
    }),
    errores: ['GEN-003'],
    ejemplo: { paquetes: [EJEMPLO_PAQUETE] },
    async manejar({ db, sesion, params, body }) {
      await db.tx(sesion.usuarioId, async (t) => {
        const k = await t.una(
          `UPDATE paquetes SET nombre = coalesce($2, nombre), precio_centavos = coalesce($3, precio_centavos),
              max_personal = coalesce($4, max_personal), max_clientes = CASE WHEN $5 THEN $6 ELSE max_clientes END
            WHERE codigo = $1 RETURNING id`,
          [params.codigo, body.nombre, body.precioCentavos, body.maxPersonal, body.maxClientes !== undefined, body.maxClientes ?? null],
        );
        if (!k) throw new BusinessException('GEN-003');
        if (body.funciones) {
          await t.query('DELETE FROM paquete_permisos WHERE paquete_id = $1', [k.id]);
          await t.query(
            `INSERT INTO paquete_permisos (paquete_id, permiso_id) SELECT $1, id FROM permisos WHERE tipo = 'funcion' AND codigo = ANY($2)`,
            [k.id, body.funciones],
          );
        }
      });
      return { paquetes: await listarPaquetes(db) };
    },
  },
  {
    metodo: 'get', ruta: '/api/admin/bitacora', tag, acceso: 'admin.bitacora',
    resumen: 'Consultar la bitácora', descripcion: 'Qué cambió, quién y cuándo, con valores de antes y después. No contiene contraseñas, códigos ni datos personales. 50 por página.',
    query: obj({ tabla: texto(40).optional(), pagina }),
    ejemplo: { registros: [{ id: '10', tabla: 'negocios', registroId: 'uuid', accion: 'UPDATE', antes: { estado: 'activo' }, despues: { estado: 'suspendido' }, usuarioId: 'uuid', fecha: '2026-12-14T16:32:00.000Z' }] },
    async manejar({ db, query }) {
      const { rows } = await db.query(
        `SELECT id, tabla, registro_id AS "registroId", accion, antes, despues, usuario_id AS "usuarioId", fecha
           FROM bitacora WHERE $1::text IS NULL OR tabla = $1 ORDER BY id DESC LIMIT 50 OFFSET $2`,
        [query.tabla ?? null, (query.pagina - 1) * 50],
      );
      return { registros: rows };
    },
  },
];
