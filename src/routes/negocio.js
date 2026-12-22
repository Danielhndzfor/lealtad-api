import { z } from 'zod';
import { config } from '../config.js';
import { BusinessException } from '../errors.js';
import { LIMITES, TIPOS } from '../lib/almacen.js';
import { enviarCodigo, exigirFuncion, versionVigente } from '../lib/dominio.js';
import { PAQUETES_DE_PAGO, prueba } from '../lib/stripe.js';
import { correo, id, obj, patron, texto } from './campos.js';

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/).describe('Color en formato #rrggbb');
// Solo https: evita enlaces javascript: o data: en la tarjeta.
const enlace = z.url({ protocol: /^https$/ }).max(300);
const ICONOS = ['circulo', 'cafe', 'tijeras', 'pan', 'hamburguesa', 'estrella', 'corazon'];
const zona = z.string().max(40).refine((z_) => Intl.supportedValuesOf('timeZone').includes(z_), 'Zona horaria desconocida');

const datosNegocio = (db, negocioId) =>
  db.una(`SELECT id, nombre, slug, giro, direccion, zona_horaria AS "zonaHoraria", estado FROM negocios WHERE id = $1`, [negocioId]);

async function programaCompleto(db, negocioId) {
  const p = await db.una(
    `SELECT p.nombre, p.color_fondo AS "colorFondo", p.color_texto AS "colorTexto", p.icono, p.enlaces, p.bienvenida,
            p.dias_dobles AS "diasDobles", n.logo_url AS "logoUrl", p.foto_url AS "fotoUrl"
       FROM programas p JOIN negocios n ON n.id = p.negocio_id WHERE p.negocio_id = $1`,
    [negocioId],
  );
  const version = await versionVigente(db, negocioId);
  return { ...p, publicado: Boolean(version), enlaceRegistro: `${config.webUrl}/n/${(await datosNegocio(db, negocioId)).slug}`, version };
}

const EJEMPLO_PROGRAMA = {
  nombre: 'Café Luna', colorFondo: '#303b65', colorTexto: '#ffffff', icono: 'cafe', logoUrl: null, fotoUrl: null,
  enlaces: { instagram: 'https://instagram.com/cafeluna' }, bienvenida: true, diasDobles: [2], publicado: true,
  enlaceRegistro: 'https://lealtad.darel.mx/n/cafe-luna',
  version: { id: 'uuid', numero: 1, sellosTotal: 5, premios: [{ enSello: 5, descripcion: 'Café gratis' }] },
};

export default [
  {
    metodo: 'get', ruta: '/api/negocio', tag: 'Negocio', acceso: 'negocio.editar',
    resumen: 'Datos de mi negocio', descripcion: 'Perfil, suscripción y funciones del paquete.',
    ejemplo: { negocio: { id: 'uuid', nombre: 'Café Luna', slug: 'cafe-luna', giro: 'Cafetería', direccion: null, zonaHoraria: 'America/Mexico_City', estado: 'activo' }, suscripcion: { paquete: 'crece', vigente: true } },
    async manejar({ db, sesion }) {
      return { negocio: await datosNegocio(db, sesion.negocioId), suscripcion: sesion.suscripcion };
    },
  },
  {
    metodo: 'put', ruta: '/api/negocio', tag: 'Negocio', acceso: 'negocio.editar', requiereVigencia: true,
    resumen: 'Actualizar mi negocio', descripcion: 'El enlace de registro (`slug`) no cambia, para no invalidar los QR impresos.',
    body: obj({ nombre: texto(80), giro: texto(60), direccion: texto(200).nullable(), zonaHoraria: zona }),
    ejemplo: { negocio: { nombre: 'Café Luna', giro: 'Cafetería' } },
    async manejar({ db, sesion, body }) {
      await db.tx(sesion.usuarioId, (t) =>
        t.query('UPDATE negocios SET nombre = $2, giro = $3, direccion = $4, zona_horaria = $5 WHERE id = $1',
          [sesion.negocioId, body.nombre, body.giro, body.direccion, body.zonaHoraria]));
      return { negocio: await datosNegocio(db, sesion.negocioId) };
    },
  },
  {
    metodo: 'get', ruta: '/api/negocio/programa', tag: 'Programa', acceso: 'programa.editar',
    resumen: 'Ver la tarjeta y sus premios', descripcion: 'Diseño actual y la versión publicada de sellos y premios (`version` es null si no se ha publicado).',
    ejemplo: EJEMPLO_PROGRAMA,
    manejar: ({ db, sesion }) => programaCompleto(db, sesion.negocioId),
  },
  {
    metodo: 'put', ruta: '/api/negocio/programa', tag: 'Programa', acceso: 'programa.editar', requiereVigencia: true,
    resumen: 'Cambiar diseño y reglas',
    descripcion: 'Envía solo lo que cambia. Se aplica de inmediato a todas las tarjetas. Iconos, enlaces, bienvenida y sello doble dependen del paquete.',
    body: obj({
      nombre: texto(60).optional(),
      colorFondo: color.optional(),
      colorTexto: color.optional(),
      icono: z.enum(ICONOS).optional(),
      enlaces: obj({ instagram: enlace.optional(), whatsapp: enlace.optional(), ubicacion: enlace.optional() }).optional(),
      bienvenida: z.boolean().optional().describe('La primera visita da 2 sellos'),
      diasDobles: z.array(z.int().min(0).max(6)).max(7).optional().describe('0 = domingo ... 6 = sábado'),
    }),
    errores: ['PLAN-001'],
    ejemplo: EJEMPLO_PROGRAMA,
    async manejar({ db, sesion, body }) {
      const { suscripcion } = sesion;
      if (body.icono && body.icono !== 'circulo') exigirFuncion(suscripcion, 'iconos.catalogo');
      if (body.enlaces && Object.keys(body.enlaces).length) exigirFuncion(suscripcion, 'enlaces');
      if (body.bienvenida) exigirFuncion(suscripcion, 'bienvenida');
      if (body.diasDobles?.length) exigirFuncion(suscripcion, 'sello_doble');
      await db.tx(sesion.usuarioId, (t) =>
        t.query(
          `UPDATE programas SET nombre = coalesce($2, nombre), color_fondo = coalesce($3, color_fondo),
             color_texto = coalesce($4, color_texto), icono = coalesce($5, icono), enlaces = coalesce($6, enlaces),
             bienvenida = coalesce($7, bienvenida), dias_dobles = coalesce($8, dias_dobles) WHERE negocio_id = $1`,
          [sesion.negocioId, body.nombre, body.colorFondo, body.colorTexto, body.icono, body.enlaces ?? null, body.bienvenida,
            body.diasDobles ? [...new Set(body.diasDobles)] : null],
        ));
      return programaCompleto(db, sesion.negocioId);
    },
  },
  {
    metodo: 'post', ruta: '/api/negocio/programa/publicar', tag: 'Programa', acceso: 'programa.editar', requiereVigencia: true, estado: 201,
    resumen: 'Publicar sellos y premios',
    descripcion: 'Crea una versión nueva. La tarjeta tiene de 3 a 10 sellos y al menos un premio; puede haber premio en cualquier sello. Cada cliente termina su tarjeta actual con su versión y usa la nueva en la siguiente.',
    body: obj({
      sellosTotal: z.int().min(3).max(10),
      premios: z.array(obj({ enSello: z.int().min(1).max(10), descripcion: texto(80) })).min(1).max(10),
    }).refine((b) => b.premios.every((p) => p.enSello <= b.sellosTotal), { message: 'Hay un premio fuera de la tarjeta', path: ['premios'] })
      .refine((b) => new Set(b.premios.map((p) => p.enSello)).size === b.premios.length, { message: 'Hay dos premios en el mismo sello', path: ['premios'] }),
    ejemplo: EJEMPLO_PROGRAMA,
    async manejar({ db, sesion, body }) {
      await db.tx(sesion.usuarioId, async (t) => {
        const p = await t.una('SELECT id FROM programas WHERE negocio_id = $1 FOR UPDATE', [sesion.negocioId]);
        const v = await t.una(
          `INSERT INTO programa_versiones (programa_id, numero, sellos_total)
           SELECT $1, coalesce(max(numero), 0) + 1, $2 FROM programa_versiones WHERE programa_id = $1 RETURNING id`,
          [p.id, body.sellosTotal],
        );
        for (const premio of body.premios) {
          await t.query('INSERT INTO premios (version_id, en_sello, descripcion) VALUES ($1, $2, $3)', [v.id, premio.enSello, premio.descripcion]);
        }
      });
      return programaCompleto(db, sesion.negocioId);
    },
  },
  {
    metodo: 'post', ruta: '/api/negocio/imagenes/subida', tag: 'Programa', acceso: 'programa.editar', requiereVigencia: true,
    resumen: 'Pedir permiso para subir una imagen',
    descripcion: 'Devuelve una URL firmada y de corta vida. Sube el archivo con `PUT` a esa URL, con el mismo `Content-Type` y exactamente `tamano` bytes, y luego llama a `/api/negocio/imagenes/confirmar`. Logo: hasta 1 MB. Foto: hasta 3 MB (desde Crece). Formatos: PNG, JPG o WebP.',
    body: obj({
      tipo: z.enum(['logo', 'foto']),
      contentType: z.enum(Object.keys(TIPOS)),
      tamano: z.int().min(1).describe('Tamaño del archivo en bytes'),
    }).refine((b) => b.tamano <= LIMITES[b.tipo], { message: 'El archivo supera el tamaño permitido', path: ['tamano'] }),
    errores: ['PLAN-001', 'IMG-001'],
    ejemplo: { clave: 'negocios/uuid/logo-uuid.png', url: 'https://...r2.cloudflarestorage.com/...', metodo: 'PUT', vence: 300 },
    async manejar({ sesion, almacen, body }) {
      if (body.tipo === 'foto') exigirFuncion(sesion.suscripcion, 'foto');
      const firma = await almacen.firmarSubida({ negocioId: sesion.negocioId, ...body });
      return { ...firma, metodo: 'PUT' };
    },
  },
  {
    metodo: 'post', ruta: '/api/negocio/imagenes/confirmar', tag: 'Programa', acceso: 'programa.editar', requiereVigencia: true,
    resumen: 'Confirmar la imagen subida',
    descripcion: 'Comprueba que el archivo existe, su tipo y tamaño, y lo asigna al programa. Reemplaza y borra la imagen anterior.',
    body: obj({ clave: z.string().max(200), tipo: z.enum(['logo', 'foto']) }),
    errores: ['PLAN-001', 'IMG-001', 'IMG-002', 'IMG-003'],
    ejemplo: EJEMPLO_PROGRAMA,
    async manejar({ db, sesion, almacen, body }) {
      if (body.tipo === 'foto') exigirFuncion(sesion.suscripcion, 'foto');
      // Solo claves que esta misma API firmó para este negocio y esta clase de imagen.
      const propia = new RegExp(`^negocios/${sesion.negocioId}/${body.tipo}-[0-9a-f-]{36}\\.(png|jpg|webp)$`);
      if (!propia.test(body.clave)) throw new BusinessException('IMG-002');
      const url = await almacen.verificar({ clave: body.clave, tipo: body.tipo });
      const anterior = await db.tx(sesion.usuarioId, async (t) => {
        if (body.tipo === 'logo') {
          const antes = await t.una('SELECT logo_url FROM negocios WHERE id = $1 FOR UPDATE', [sesion.negocioId]);
          await t.query('UPDATE negocios SET logo_url = $2 WHERE id = $1', [sesion.negocioId, url]);
          return antes.logo_url;
        }
        const antes = await t.una('SELECT foto_url FROM programas WHERE negocio_id = $1 FOR UPDATE', [sesion.negocioId]);
        await t.query('UPDATE programas SET foto_url = $2 WHERE negocio_id = $1', [sesion.negocioId, url]);
        return antes.foto_url;
      });
      if (anterior && anterior !== url) await almacen.borrar(anterior);
      return programaCompleto(db, sesion.negocioId);
    },
  },
  {
    metodo: 'delete', ruta: '/api/negocio/imagenes/:tipo', tag: 'Programa', acceso: 'programa.editar', requiereVigencia: true,
    resumen: 'Quitar el logo o la foto',
    params: obj({ tipo: z.enum(['logo', 'foto']) }),
    ejemplo: EJEMPLO_PROGRAMA,
    async manejar({ db, sesion, almacen, params }) {
      const anterior = await db.tx(sesion.usuarioId, async (t) => {
        if (params.tipo === 'logo') {
          const antes = await t.una('SELECT logo_url FROM negocios WHERE id = $1 FOR UPDATE', [sesion.negocioId]);
          await t.query('UPDATE negocios SET logo_url = NULL WHERE id = $1', [sesion.negocioId]);
          return antes.logo_url;
        }
        const antes = await t.una('SELECT foto_url FROM programas WHERE negocio_id = $1 FOR UPDATE', [sesion.negocioId]);
        await t.query('UPDATE programas SET foto_url = NULL WHERE negocio_id = $1', [sesion.negocioId]);
        return antes.foto_url;
      });
      await almacen.borrar(anterior);
      return programaCompleto(db, sesion.negocioId);
    },
  },
  {
    metodo: 'get', ruta: '/api/negocio/suscripcion', tag: 'Suscripción', acceso: 'negocio.editar',
    resumen: 'Ver mi suscripción',
    descripcion: 'Paquete actual, hasta cuándo está pagado y si ya tiene cobro en línea.',
    ejemplo: { paquete: 'crece', venceEn: '2027-01-20', esPrueba: false, vigente: true, cobroActivo: true, cobroDisponible: true },
    async manejar({ db, sesion, stripe }) {
      const { paquete, venceEn, esPrueba, vigente } = sesion.suscripcion;
      const n = await db.una('SELECT stripe_subscription_id AS s FROM negocios WHERE id = $1', [sesion.negocioId]);
      return { paquete, venceEn, esPrueba, vigente, cobroActivo: Boolean(n.s), cobroDisponible: stripe.activo };
    },
  },
  {
    metodo: 'post', ruta: '/api/negocio/suscripcion/checkout', tag: 'Suscripción', acceso: 'negocio.editar',
    resumen: 'Contratar o cambiar de paquete',
    descripcion: 'Devuelve el enlace de pago de Stripe. Si al negocio le queda prueba gratis (más de 2 días), el primer cobro se hace hasta que termine. Mensual, en pesos mexicanos.',
    body: obj({ paquete: z.enum(PAQUETES_DE_PAGO) }),
    errores: ['PAG-001', 'PAG-002'],
    ejemplo: { url: 'https://checkout.stripe.com/c/pay/cs_test_...' },
    async manejar({ db, sesion, body, stripe }) {
      if (!stripe.activo) throw new BusinessException('PAG-001');
      let { s: clienteId, nombre } = await db.una('SELECT stripe_customer_id AS s, nombre FROM negocios WHERE id = $1', [sesion.negocioId]);
      if (!clienteId) {
        const { correo } = await db.una('SELECT correo FROM usuarios WHERE id = $1', [sesion.usuarioId]);
        clienteId = (await stripe.crearCliente({ correo, nombre, negocioId: sesion.negocioId })).id;
        await db.query('UPDATE negocios SET stripe_customer_id = $2 WHERE id = $1 AND stripe_customer_id IS NULL', [sesion.negocioId, clienteId]);
        // Si dos solicitudes se cruzaron, vale la que ganó.
        clienteId = (await db.una('SELECT stripe_customer_id AS s FROM negocios WHERE id = $1', [sesion.negocioId])).s;
      }
      const sesionPago = await stripe.checkout({
        clienteId,
        paquete: body.paquete,
        pruebaHasta: prueba(sesion.suscripcion),
        urlExito: `${config.webUrl}/suscripcion?pago=ok`,
        urlCancelar: `${config.webUrl}/suscripcion?pago=cancelado`,
      });
      return { url: sesionPago.url };
    },
  },
  {
    metodo: 'post', ruta: '/api/negocio/suscripcion/portal', tag: 'Suscripción', acceso: 'negocio.editar',
    resumen: 'Administrar mi cobro',
    descripcion: 'Devuelve el enlace al portal de Stripe: cambiar tarjeta, ver facturas o cancelar.',
    errores: ['PAG-001', 'PAG-002', 'PAG-003'],
    ejemplo: { url: 'https://billing.stripe.com/p/session/...' },
    async manejar({ db, sesion, stripe }) {
      if (!stripe.activo) throw new BusinessException('PAG-001');
      const n = await db.una('SELECT stripe_customer_id AS s FROM negocios WHERE id = $1', [sesion.negocioId]);
      if (!n.s) throw new BusinessException('PAG-003');
      const s = await stripe.portal({ clienteId: n.s, urlRegreso: `${config.webUrl}/suscripcion` });
      return { url: s.url };
    },
  },
  {
    metodo: 'get', ruta: '/api/negocio/equipo', tag: 'Equipo', acceso: 'equipo.gestionar',
    resumen: 'Ver mi equipo', descripcion: 'Miembros (activos e inactivos), invitaciones pendientes y el límite del paquete.',
    ejemplo: { maxPersonal: 5, miembros: [{ id: 'uuid', nombres: 'Marta', apellidos: 'Ruiz', correo: 'marta@ejemplo.com', rol: 'personal', activo: true }], invitaciones: ['juan@ejemplo.com'] },
    async manejar({ db, sesion }) {
      const miembros = await db.query(
        `SELECT m.id, u.nombres, u.apellidos, u.correo, u.telefono, r.codigo AS rol, m.activo
           FROM miembros m JOIN usuarios u ON u.id = m.usuario_id JOIN roles r ON r.id = m.rol_id
          WHERE m.negocio_id = $1 ORDER BY r.codigo, u.nombres`,
        [sesion.negocioId],
      );
      const pendientes = await db.query(
        `SELECT DISTINCT correo FROM codigos_verificacion WHERE negocio_id = $1 AND proposito = 'invitacion' AND vence_en > now() AND intentos < 5 ORDER BY 1`,
        [sesion.negocioId],
      );
      return { maxPersonal: sesion.suscripcion.maxPersonal, miembros: miembros.rows, invitaciones: pendientes.rows.map((r) => r.correo) };
    },
  },
  {
    metodo: 'post', ruta: '/api/negocio/equipo/invitaciones', tag: 'Equipo', acceso: 'equipo.gestionar', requiereVigencia: true, estado: 201,
    resumen: 'Invitar personal', descripcion: 'Envía un código de 6 dígitos que vence en 7 días. Las invitaciones pendientes cuentan para el límite del paquete.',
    body: obj({ correo }),
    errores: ['PLAN-002', 'EQP-002'],
    ejemplo: { mensaje: 'Invitación enviada' },
    async manejar({ db, mail, sesion, body }) {
      const ya = await db.una(
        `SELECT 1 FROM miembros m JOIN usuarios u ON u.id = m.usuario_id WHERE m.negocio_id = $1 AND u.correo = $2 AND m.activo`,
        [sesion.negocioId, body.correo],
      );
      if (ya) throw new BusinessException('EQP-002');
      const { n } = await db.una(
        `SELECT (SELECT count(*) FROM miembros m JOIN roles r ON r.id = m.rol_id
                  WHERE m.negocio_id = $1 AND m.activo AND r.codigo = 'personal')::int
              + (SELECT count(DISTINCT correo) FROM codigos_verificacion
                  WHERE negocio_id = $1 AND proposito = 'invitacion' AND vence_en > now() AND intentos < 5 AND correo <> $2)::int AS n`,
        [sesion.negocioId, body.correo],
      );
      if (n >= sesion.suscripcion.maxPersonal) throw new BusinessException('PLAN-002');
      const negocio = await datosNegocio(db, sesion.negocioId);
      await enviarCodigo({ db, mail }, {
        correo: body.correo, proposito: 'invitacion', negocioId: sesion.negocioId, minutos: 7 * 24 * 60,
        asunto: `Te invitaron al equipo de ${negocio.nombre}`,
        texto: `Descarga la app de lealtad de darel o entra a ${config.webUrl}/invitacion para aceptar.`,
      });
      return { mensaje: 'Invitación enviada' };
    },
  },
  {
    metodo: 'delete', ruta: '/api/negocio/equipo/:id', tag: 'Equipo', acceso: 'equipo.gestionar',
    resumen: 'Quitar acceso a una persona', descripcion: 'Desactiva al miembro y cierra sus sesiones. Su historial se conserva. El dueño no se puede quitar.',
    params: id,
    errores: ['EQP-001'],
    ejemplo: { mensaje: 'Acceso retirado' },
    async manejar({ db, sesion, params }) {
      await db.tx(sesion.usuarioId, async (t) => {
        const m = await t.una(
          `UPDATE miembros SET activo = false WHERE id = $1 AND negocio_id = $2
              AND rol_id = (SELECT id FROM roles WHERE codigo = 'personal') RETURNING usuario_id`,
          [params.id, sesion.negocioId],
        );
        if (!m) throw new BusinessException('EQP-001');
        await t.query('UPDATE sesiones SET revocada_en = now() WHERE usuario_id = $1 AND negocio_id = $2 AND revocada_en IS NULL', [m.usuario_id, sesion.negocioId]);
      });
      return { mensaje: 'Acceso retirado' };
    },
  },
  {
    metodo: 'get', ruta: '/api/negocio/clientes', tag: 'Clientes', acceso: 'clientes.ver',
    resumen: 'Lista de mis clientes', descripcion: 'Solo clientes con tarjeta en tu negocio, 50 por página, ordenados por última visita.',
    query: obj({ q: texto(60).optional().describe('Busca en nombre o correo'), pagina: z.coerce.number().int().min(1).max(10_000).default(1) }),
    ejemplo: { total: 1, pagina: 1, clientes: [{ id: 'uuid', nombre: 'Ana', correo: 'ana@ejemplo.com', sellos: 3, completadas: 1, ultimaVisita: '2026-12-14T16:32:00.000Z' }] },
    async manejar({ db, sesion, query }) {
      const filtro = query.q ? patron(query.q) : null;
      const donde = `FROM tarjetas t JOIN clientes c ON c.id = t.cliente_id
        WHERE t.negocio_id = $1 AND t.activa AND ($2::text IS NULL OR t.nombre ILIKE $2 OR c.correo ILIKE $2)`;
      const { total } = await db.una(`SELECT count(*)::int AS total ${donde}`, [sesion.negocioId, filtro]);
      const { rows } = await db.query(
        `SELECT t.id, t.nombre, c.correo, t.sellos, t.completadas, t.ultima_visita AS "ultimaVisita" ${donde}
          ORDER BY t.ultima_visita DESC NULLS LAST, t.id LIMIT 50 OFFSET $3`,
        [sesion.negocioId, filtro, (query.pagina - 1) * 50],
      );
      return { total, pagina: query.pagina, clientes: rows };
    },
  },
  {
    metodo: 'get', ruta: '/api/negocio/panel', tag: 'Panel', acceso: 'panel.ver',
    resumen: 'Cifras del negocio',
    descripcion: 'Semanas de la más antigua a la actual: 1 en Inicial, 8 con gráfica. `frecuentes` y `ausentes` solo en paquetes con panel avanzado (null si no).',
    ejemplo: {
      semanas: [{ semana: '2026-12-14', clientesNuevos: 4, sellos: 31, canjes: 3, regresaron: 12 }],
      uso: { clientes: 160, maximo: 200, cercaDelLimite: true },
      frecuentes: [{ nombre: 'Ana', sellos: 9 }],
      ausentes: [{ nombre: 'Beto', ultimaVisita: '2026-10-02T18:00:00.000Z' }],
    },
    async manejar({ db, sesion }) {
      const { funciones, maxClientes } = sesion.suscripcion;
      const semanas = funciones.includes('panel.grafica') ? 8 : 1;
      const { rows } = await db.query(
        `WITH n AS (SELECT zona_horaria AS tz FROM negocios WHERE id = $1),
         s AS (SELECT (date_trunc('week', now() AT TIME ZONE n.tz) - make_interval(weeks => i))::date AS semana
                 FROM n, generate_series(0, $2::int - 1) AS i),
         mov AS (SELECT m.tipo, m.cantidad, m.tarjeta_id, (m.creado_en AT TIME ZONE n.tz)::date AS dia
                   FROM movimientos m, n
                  WHERE m.negocio_id = $1 AND m.tipo <> 'anulacion'
                    AND NOT EXISTS (SELECT 1 FROM movimientos a WHERE a.anula_id = m.id))
         SELECT to_char(s.semana, 'YYYY-MM-DD') AS semana,
           (SELECT count(*) FROM tarjetas t, n WHERE t.negocio_id = $1
              AND date_trunc('week', t.creado_en AT TIME ZONE n.tz)::date = s.semana)::int AS "clientesNuevos",
           (SELECT coalesce(sum(cantidad), 0) FROM mov WHERE tipo = 'sello' AND dia BETWEEN s.semana AND s.semana + 6)::int AS sellos,
           (SELECT count(*) FROM mov WHERE tipo = 'canje' AND dia BETWEEN s.semana AND s.semana + 6)::int AS canjes,
           (SELECT count(DISTINCT a.tarjeta_id) FROM mov a WHERE a.tipo = 'sello' AND a.dia BETWEEN s.semana AND s.semana + 6
              AND EXISTS (SELECT 1 FROM mov b WHERE b.tarjeta_id = a.tarjeta_id AND b.tipo = 'sello' AND b.dia < a.dia))::int AS regresaron
         FROM s ORDER BY s.semana`,
        [sesion.negocioId, semanas],
      );
      const { total } = await db.una('SELECT count(*)::int AS total FROM tarjetas WHERE negocio_id = $1 AND activa', [sesion.negocioId]);
      let frecuentes = null;
      let ausentes = null;
      if (funciones.includes('panel.avanzado')) {
        frecuentes = (await db.query(
          `SELECT t.nombre, sum(m.cantidad)::int AS sellos FROM movimientos m JOIN tarjetas t ON t.id = m.tarjeta_id
            WHERE m.negocio_id = $1 AND t.activa AND m.tipo = 'sello' AND m.creado_en > now() - interval '90 days'
              AND NOT EXISTS (SELECT 1 FROM movimientos a WHERE a.anula_id = m.id)
            GROUP BY t.id ORDER BY sellos DESC LIMIT 10`,
          [sesion.negocioId],
        )).rows;
        ausentes = (await db.query(
          `SELECT nombre, ultima_visita AS "ultimaVisita" FROM tarjetas
            WHERE negocio_id = $1 AND activa AND ultima_visita < now() - interval '30 days' ORDER BY ultima_visita DESC LIMIT 50`,
          [sesion.negocioId],
        )).rows;
      }
      return {
        semanas: rows,
        uso: { clientes: total, maximo: maxClientes, cercaDelLimite: Boolean(maxClientes) && total >= maxClientes * 0.8 },
        frecuentes,
        ausentes,
      };
    },
  },
];
