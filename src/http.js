// Cada endpoint se declara una sola vez: de ahí salen la ruta, su validación,
// sus permisos y su documentación. Así la documentación no se desfasa del código.
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { BusinessException, ERRORES, manejadorDeErrores } from './errors.js';
import { cargarSesion } from './security.js';
import { suscripcionDe } from './lib/dominio.js';

const PARTES = ['params', 'query', 'body'];

function validar(def, req) {
  const datos = {};
  for (const parte of PARTES) {
    if (!def[parte]) continue;
    const r = def[parte].safeParse(req[parte] ?? {});
    if (!r.success) {
      throw new BusinessException('GEN-001', r.error.issues.map((i) => ({ campo: [parte, ...i.path].join('.'), problema: i.message })));
    }
    datos[parte] = r.data;
  }
  return datos;
}

const limitador = ({ maximo, soloFallos }) =>
  rateLimit({
    windowMs: 15 * 60_000,
    limit: maximo,
    skipSuccessfulRequests: soloFallos,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next) => next(new BusinessException('GEN-004')),
  });

async function autorizar(def, db, req) {
  if (def.acceso === 'publico') return null;
  const sesion = await cargarSesion(db, req);
  if (def.acceso === 'sesion') return sesion;
  if (!sesion.permisos.has(def.acceso)) throw new BusinessException('AUT-003');
  if (!def.acceso.startsWith('admin.')) {
    if (!sesion.negocioId) throw new BusinessException('AUT-003');
    if (sesion.estadoNegocio !== 'activo') throw new BusinessException('NEG-002');
    sesion.suscripcion = await suscripcionDe(db, sesion.negocioId);
    if (def.requiereVigencia && !sesion.suscripcion.vigente) throw new BusinessException('NEG-003');
  }
  return sesion;
}

export function montar(rutas, { db, mail, almacen, wallet, stripe, limites }) {
  const router = Router();
  for (const def of rutas) {
    const previos = limites && def.limite ? [limitador(def.limite)] : [];
    router[def.metodo](def.ruta, ...previos, async (req, res) => {
      const sesion = await autorizar(def, db, req);
      const datos = validar(def, req);
      res.status(def.estado ?? 200);
      res.json(await def.manejar({ ...datos, sesion, db, mail, almacen, wallet, stripe, req, res }));
    });
  }
  router.use(manejadorDeErrores);
  return router;
}

// ---------- OpenAPI ----------
const esquema = (s) => {
  const { $schema, ...json } = z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' });
  return json;
};

function parametros(def) {
  return ['params', 'query'].flatMap((parte) => {
    if (!def[parte]) return [];
    const { properties = {}, required = [] } = esquema(def[parte]);
    return Object.entries(properties).map(([name, schema]) => ({
      name,
      in: parte === 'params' ? 'path' : 'query',
      required: parte === 'params' || required.includes(name),
      description: schema.description,
      schema,
    }));
  });
}

function erroresDe(def) {
  const codigos = new Set(def.errores ?? []);
  if (PARTES.some((p) => def[p])) codigos.add('GEN-001');
  if (def.body) codigos.add('GEN-002').add('GEN-005');
  if (def.acceso !== 'publico') codigos.add('AUT-001').add('AUT-006');
  if (!['publico', 'sesion'].includes(def.acceso)) {
    codigos.add('AUT-003');
    if (!def.acceso.startsWith('admin.')) codigos.add('NEG-002');
  }
  if (def.requiereVigencia) codigos.add('NEG-003');
  codigos.add('GEN-004').add('SYS-001').add('SYS-002');
  return [...codigos];
}

function respuestas(def) {
  const salida = {
    [def.estado ?? 200]: { description: 'Correcto', content: { 'application/json': { example: def.ejemplo } } },
  };
  for (const codigo of erroresDe(def)) {
    const { status, nombre, mensaje } = ERRORES[codigo];
    salida[status] ??= { description: '', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }, examples: {} } } };
    salida[status].description += `${salida[status].description ? '\n' : ''}- **${codigo}** ${nombre}: ${mensaje}`;
    salida[status].content['application/json'].examples[codigo] = {
      value: { error: { codigo, nombre, mensaje, solicitud: '3f1c9a0e-6d2b-4f57-9a55-0e7c1b2d4a10' } },
    };
  }
  return salida;
}

const INTRO = `API de la plataforma de tarjetas de lealtad de darel.

## Autenticación
- **App móvil:** \`POST /api/auth/login\` con \`"cliente": "app"\` devuelve un token. Envíalo como \`Authorization: Bearer <token>\`.
- **Web:** con \`"cliente": "web"\` (por omisión) la sesión queda en una cookie \`httpOnly\`; envía las peticiones con \`credentials: 'include'\`.

## Errores
Todos tienen la forma \`{ "error": { "codigo", "nombre", "mensaje", "detalles", "solicitud" } }\`.
\`codigo\` es estable y es lo que debe revisar el cliente; \`solicitud\` sirve para localizar el caso en los registros.

| Código | HTTP | Nombre |
|---|---|---|
${Object.entries(ERRORES).map(([c, e]) => `| ${c} | ${e.status} | ${e.nombre} |`).join('\n')}`;

export function documentar(rutas, etiquetas) {
  const paths = {};
  for (const def of rutas) {
    const ruta = def.ruta.replace(/:(\w+)/g, '{$1}');
    const acceso = def.acceso === 'publico' ? 'Pública, sin sesión.' : def.acceso === 'sesion' ? 'Requiere sesión.' : `Requiere sesión con el permiso \`${def.acceso}\`.`;
    paths[ruta] ??= {};
    paths[ruta][def.metodo] = {
      tags: [def.tag],
      summary: def.resumen,
      description: `${def.descripcion}\n\n**Acceso:** ${acceso}${def.requiereVigencia ? ' La suscripción debe estar vigente.' : ''}`,
      security: def.acceso === 'publico' ? [] : [{ bearer: [] }, { cookie: [] }],
      parameters: parametros(def),
      ...(def.body && { requestBody: { required: true, content: { 'application/json': { schema: esquema(def.body) } } } }),
      responses: respuestas(def),
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'API de Lealtad · darel', version: '1.0.0', description: INTRO },
    tags: etiquetas,
    paths,
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer' },
        cookie: { type: 'apiKey', in: 'cookie', name: 'sid' },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              required: ['codigo', 'nombre', 'mensaje', 'solicitud'],
              properties: {
                codigo: { type: 'string' },
                nombre: { type: 'string' },
                mensaje: { type: 'string' },
                detalles: { type: 'array', items: { type: 'object', properties: { campo: { type: 'string' }, problema: { type: 'string' } } } },
                solicitud: { type: 'string', format: 'uuid' },
              },
            },
          },
        },
      },
    },
  };
}
