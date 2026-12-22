import { z } from 'zod';
import { BusinessException } from '../errors.js';
import { versionConPremios, versionVigente, vistaTarjeta } from '../lib/dominio.js';
import { sincronizarPase } from '../lib/wallet.js';
import { aplicarSellos } from '../lib/sellos.js';
import { hmac } from '../security.js';
import { EJEMPLO_TARJETA, id, obj, patron, texto } from './campos.js';

const tag = 'Escáner';
const acceso = 'escaner.usar';
const operacionId = z.uuid().describe('UUID nuevo por cada toque; al reintentar se repite el mismo');
const AVISO_MINUTOS = 10;
const DESHACER_MINUTOS = 5;

// Toda búsqueda va acotada al negocio de la sesión: es lo que impide ver tarjetas ajenas.
async function tarjetaPor(db, negocioId, columna, valor) {
  const t = await db.una(`SELECT id FROM tarjetas WHERE ${columna} = $1 AND negocio_id = $2 AND activa`, [valor, negocioId]);
  if (!t) throw new BusinessException('TAR-001');
  return { tarjeta: await vistaTarjeta(db, t.id) };
}

const bloquear = async (t, negocioId, tarjetaId) => {
  const tarjeta = await t.una('SELECT * FROM tarjetas WHERE id = $1 AND negocio_id = $2 AND activa FOR UPDATE', [tarjetaId, negocioId]);
  if (!tarjeta) throw new BusinessException('TAR-001');
  return tarjeta;
};

/** Si la operación ya se registró, devuelve su movimiento para no contarla dos veces. */
async function repetida(t, negocioId, operacion, tarjetaId, tipo) {
  const m = await t.una('SELECT id, tarjeta_id, tipo FROM movimientos WHERE negocio_id = $1 AND operacion_id = $2', [negocioId, operacion]);
  if (m && (m.tarjeta_id !== tarjetaId || m.tipo !== tipo)) throw new BusinessException('TAR-006');
  return m;
}

// El primer sello de la vida de la tarjeta puede ser de bienvenida; nunca se acumula con el doble.
async function motivoDelSello(t, tarjeta, funciones) {
  const p = await t.una(
    `SELECT p.bienvenida, extract(dow FROM now() AT TIME ZONE n.zona_horaria)::int = ANY(p.dias_dobles) AS "hoyDoble"
       FROM programas p JOIN negocios n ON n.id = p.negocio_id WHERE p.negocio_id = $1`,
    [tarjeta.negocio_id],
  );
  if (p.bienvenida && funciones.includes('bienvenida') && tarjeta.sellos === 0 && tarjeta.completadas === 0 && tarjeta.cliente_id) {
    const { correo } = await t.una('SELECT correo FROM clientes WHERE id = $1', [tarjeta.cliente_id]);
    const nueva = await t.una(
      'INSERT INTO bienvenidas (negocio_id, huella) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id',
      [tarjeta.negocio_id, hmac(correo)],
    );
    if (nueva) return 'bienvenida';
  }
  return p.hoyDoble && funciones.includes('sello_doble') ? 'doble' : 'visita';
}

const EJEMPLO_MOVIMIENTO = { repetido: false, movimientoId: 'uuid', tarjeta: EJEMPLO_TARJETA };

export default [
  {
    metodo: 'post', ruta: '/api/escaner/pase', tag, acceso,
    resumen: 'Leer el QR de un pase', descripcion: 'Devuelve la tarjeta del código escaneado, solo si es de tu negocio. No suma nada.',
    body: obj({ qr: texto(60).describe('Contenido leído del QR') }),
    errores: ['TAR-001'],
    ejemplo: { tarjeta: EJEMPLO_TARJETA },
    manejar: ({ db, sesion, body }) => tarjetaPor(db, sesion.negocioId, 'qr_token', body.qr),
  },
  {
    metodo: 'get', ruta: '/api/escaner/tarjetas', tag, acceso,
    resumen: 'Buscar cliente por nombre o correo', descripcion: 'Respaldo cuando el cliente no trae su pase. Hasta 10 resultados de tu negocio.',
    query: obj({ q: texto(60, 2) }),
    ejemplo: { tarjetas: [{ id: 'uuid', nombre: 'Ana', correo: 'ana@ejemplo.com', sellos: 3 }] },
    async manejar({ db, sesion, query }) {
      const { rows } = await db.query(
        `SELECT t.id, t.nombre, c.correo, t.sellos FROM tarjetas t JOIN clientes c ON c.id = t.cliente_id
          WHERE t.negocio_id = $1 AND t.activa AND (t.nombre ILIKE $2 OR c.correo ILIKE $2) ORDER BY t.nombre LIMIT 10`,
        [sesion.negocioId, patron(query.q)],
      );
      return { tarjetas: rows };
    },
  },
  {
    metodo: 'get', ruta: '/api/escaner/tarjetas/:id', tag, acceso,
    resumen: 'Ver una tarjeta', descripcion: 'Sellos, próximo premio y premios pendientes de canje.',
    params: id,
    errores: ['TAR-001'],
    ejemplo: { tarjeta: EJEMPLO_TARJETA },
    manejar: ({ db, sesion, params }) => tarjetaPor(db, sesion.negocioId, 'id', params.id),
  },
  {
    metodo: 'post', ruta: '/api/escaner/tarjetas/:id/sellos', tag, acceso, requiereVigencia: true, estado: 201,
    resumen: 'Sumar un sello',
    descripcion: `Suma 1 sello, o 2 si aplica bienvenida o sello doble. Responde **201** al registrar y **200** con \`repetido: true\` si el \`operacionId\` ya se usó. Si hubo un sello hace menos de ${AVISO_MINUTOS} minutos responde **TAR-002**: pide confirmación y reenvía con \`confirmar: true\`.`,
    params: id,
    body: obj({ operacionId, confirmar: z.boolean().default(false) }),
    errores: ['TAR-001', 'TAR-002', 'TAR-006'],
    ejemplo: { ...EJEMPLO_MOVIMIENTO, motivo: 'visita', premiosGanados: ['Galleta'], completo: false },
    async manejar({ db, sesion, params, body, res, wallet }) {
      const r = await db.tx(sesion.usuarioId, async (t) => {
        const tarjeta = await bloquear(t, sesion.negocioId, params.id);
        const previo = await repetida(t, sesion.negocioId, body.operacionId, tarjeta.id, 'sello');
        if (previo) return { repetido: true, movimientoId: previo.id };

        const reciente = await t.una(
          `SELECT 1 FROM movimientos m WHERE m.tarjeta_id = $1 AND m.tipo = 'sello'
              AND m.creado_en > now() - make_interval(mins => $2)
              AND NOT EXISTS (SELECT 1 FROM movimientos a WHERE a.anula_id = m.id)`,
          [tarjeta.id, AVISO_MINUTOS],
        );
        if (reciente && !body.confirmar) throw new BusinessException('TAR-002');

        const motivo = await motivoDelSello(t, tarjeta, sesion.suscripcion.funciones);
        const cantidad = motivo === 'visita' ? 1 : 2;
        const paso = aplicarSellos({
          sellos: tarjeta.sellos,
          version: await versionConPremios(t, tarjeta.version_id),
          vigente: await versionVigente(t, sesion.negocioId),
          cantidad,
        });
        const m = await t.una(
          `INSERT INTO movimientos (negocio_id, tarjeta_id, usuario_id, tipo, motivo, cantidad, operacion_id, anterior)
           VALUES ($1, $2, $3, 'sello', $4, $5, $6, $7) RETURNING id`,
          [sesion.negocioId, tarjeta.id, sesion.usuarioId, motivo, cantidad, body.operacionId,
            { sellos: tarjeta.sellos, completadas: tarjeta.completadas, versionId: tarjeta.version_id, ultimaVisita: tarjeta.ultima_visita }],
        );
        await t.query(
          'UPDATE tarjetas SET sellos = $2, completadas = completadas + $3, version_id = $4, ultima_visita = now() WHERE id = $1',
          [tarjeta.id, paso.sellos, paso.completadas, paso.version.id],
        );
        for (const descripcion of paso.ganados) {
          await t.query('INSERT INTO premios_ganados (tarjeta_id, movimiento_id, descripcion) VALUES ($1, $2, $3)', [tarjeta.id, m.id, descripcion]);
        }
        return { repetido: false, movimientoId: m.id, motivo, premiosGanados: paso.ganados, completo: paso.completadas > 0 };
      });
      if (r.repetido) res.status(200);
      else sincronizarPase({ db, wallet }, params.id, { premios: r.premiosGanados });
      return { ...r, tarjeta: await vistaTarjeta(db, params.id) };
    },
  },
  {
    metodo: 'post', ruta: '/api/escaner/premios/:id/canjear', tag, acceso, estado: 201,
    resumen: 'Canjear un premio',
    descripcion: 'Entrega un premio pendiente (usa el `id` de `premiosPendientes`). Se permite aunque la suscripción esté vencida: el cliente ya lo ganó.',
    params: id,
    body: obj({ operacionId }),
    errores: ['TAR-003', 'TAR-004', 'TAR-006'],
    ejemplo: EJEMPLO_MOVIMIENTO,
    async manejar({ db, sesion, params, body, res, wallet }) {
      const r = await db.tx(sesion.usuarioId, async (t) => {
        const premio = await t.una(
          `SELECT g.tarjeta_id FROM premios_ganados g JOIN tarjetas t ON t.id = g.tarjeta_id WHERE g.id = $1 AND t.negocio_id = $2 AND t.activa`,
          [params.id, sesion.negocioId],
        );
        if (!premio) throw new BusinessException('TAR-003');
        await bloquear(t, sesion.negocioId, premio.tarjeta_id);
        const previo = await repetida(t, sesion.negocioId, body.operacionId, premio.tarjeta_id, 'canje');
        if (previo) return { repetido: true, movimientoId: previo.id, tarjetaId: premio.tarjeta_id };

        const actual = await t.una('SELECT canje_id FROM premios_ganados WHERE id = $1', [params.id]);
        if (!actual) throw new BusinessException('TAR-003');
        if (actual.canje_id) throw new BusinessException('TAR-004');
        const m = await t.una(
          `INSERT INTO movimientos (negocio_id, tarjeta_id, usuario_id, tipo, operacion_id) VALUES ($1, $2, $3, 'canje', $4) RETURNING id`,
          [sesion.negocioId, premio.tarjeta_id, sesion.usuarioId, body.operacionId],
        );
        await t.query('UPDATE premios_ganados SET canje_id = $2 WHERE id = $1', [params.id, m.id]);
        return { repetido: false, movimientoId: m.id, tarjetaId: premio.tarjeta_id };
      });
      if (r.repetido) res.status(200);
      const { tarjetaId, ...resto } = r;
      if (!r.repetido) sincronizarPase({ db, wallet }, tarjetaId);
      return { ...resto, tarjeta: await vistaTarjeta(db, tarjetaId) };
    },
  },
  {
    metodo: 'post', ruta: '/api/escaner/movimientos/:id/deshacer', tag, acceso,
    resumen: 'Deshacer el último movimiento',
    descripcion: `Solo el movimiento más reciente de la tarjeta, durante ${DESHACER_MINUTOS} minutos, por quien lo hizo o por el dueño. No borra nada: agrega una anulación.`,
    params: id,
    errores: ['TAR-005'],
    ejemplo: { tarjeta: EJEMPLO_TARJETA },
    async manejar({ db, sesion, params, wallet }) {
      const tarjetaId = await db.tx(sesion.usuarioId, async (t) => {
        const hallado = await t.una('SELECT tarjeta_id FROM movimientos WHERE id = $1 AND negocio_id = $2', [params.id, sesion.negocioId]);
        if (!hallado) throw new BusinessException('TAR-005');
        const tarjeta = await bloquear(t, sesion.negocioId, hallado.tarjeta_id);
        const m = await t.una(
          `SELECT m.*, m.creado_en > now() - make_interval(mins => $2) AS a_tiempo FROM movimientos m
            WHERE m.tarjeta_id = $1 AND m.tipo <> 'anulacion' AND NOT EXISTS (SELECT 1 FROM movimientos a WHERE a.anula_id = m.id)
            ORDER BY m.secuencia DESC LIMIT 1`,
          [tarjeta.id, DESHACER_MINUTOS],
        );
        if (m?.id !== params.id || !m.a_tiempo || (m.usuario_id !== sesion.usuarioId && sesion.rol !== 'dueno')) {
          throw new BusinessException('TAR-005');
        }
        if (m.tipo === 'canje') {
          await t.query('UPDATE premios_ganados SET canje_id = NULL WHERE canje_id = $1', [m.id]);
        } else {
          await t.query('DELETE FROM premios_ganados WHERE movimiento_id = $1', [m.id]);
          await t.query('UPDATE tarjetas SET sellos = $2, completadas = $3, version_id = $4, ultima_visita = $5 WHERE id = $1',
            [tarjeta.id, m.anterior.sellos, m.anterior.completadas, m.anterior.versionId, m.anterior.ultimaVisita]);
          if (m.motivo === 'bienvenida') {
            const { correo } = await t.una('SELECT correo FROM clientes WHERE id = $1', [tarjeta.cliente_id]);
            await t.query('DELETE FROM bienvenidas WHERE negocio_id = $1 AND huella = $2', [sesion.negocioId, hmac(correo)]);
          }
        }
        await t.query(
          `INSERT INTO movimientos (negocio_id, tarjeta_id, usuario_id, tipo, cantidad, anula_id) VALUES ($1, $2, $3, 'anulacion', $4, $5)`,
          [sesion.negocioId, tarjeta.id, sesion.usuarioId, m.cantidad, m.id],
        );
        return tarjeta.id;
      });
      sincronizarPase({ db, wallet }, tarjetaId);
      return { tarjeta: await vistaTarjeta(db, tarjetaId) };
    },
  },
  {
    metodo: 'get', ruta: '/api/escaner/historial', tag, acceso,
    resumen: 'Historial del turno', descripcion: 'Movimientos de tu negocio en las últimas 12 horas, con quién los hizo (máximo 100).',
    ejemplo: { movimientos: [{ id: 'uuid', tipo: 'sello', cantidad: 1, motivo: 'visita', cliente: 'Ana', hechoPor: 'Luis', fecha: '2026-12-14T16:32:00.000Z', anulado: false }] },
    async manejar({ db, sesion }) {
      const { rows } = await db.query(
        `SELECT m.id, m.tipo, m.cantidad, m.motivo, t.nombre AS cliente, u.nombres AS "hechoPor", m.creado_en AS fecha,
                EXISTS (SELECT 1 FROM movimientos a WHERE a.anula_id = m.id) AS anulado
           FROM movimientos m JOIN tarjetas t ON t.id = m.tarjeta_id JOIN usuarios u ON u.id = m.usuario_id
          WHERE m.negocio_id = $1 AND m.creado_en > now() - interval '12 hours' ORDER BY m.secuencia DESC LIMIT 100`,
        [sesion.negocioId],
      );
      return { movimientos: rows };
    },
  },
];
