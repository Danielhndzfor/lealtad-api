import { randomUUID } from 'node:crypto';
import { apiReference } from '@scalar/express-api-reference';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { BusinessException, manejadorDeErrores } from './errors.js';
import { documentar, montar } from './http.js';
import { crearAlmacen } from './lib/almacen.js';
import { crearStripe, webhookStripe } from './lib/stripe.js';
import { crearWallet, datosSellos, firmaSellos } from './lib/wallet.js';
import { pngSellos } from './lib/imagen-sellos.js';
import { iguales } from './security.js';
import { ETIQUETAS, RUTAS } from './routes/index.js';

// La documentación carga Scalar desde jsDelivr, así que solo ahí se relaja la política.
const cspDocs = helmet.contentSecurityPolicy({
  directives: {
    'script-src': ["'self'", "'unsafe-inline'", 'https://cdn.jsdelivr.net'],
    'connect-src': ["'self'"],
    'font-src': ["'self'", 'https:', 'data:'],
  },
});

function claveDocs(req, res, next) {
  const { usuario, password } = config.docs;
  if (!usuario || !password) return next();
  const recibido = Buffer.from(req.get('authorization')?.match(/^Basic (.+)$/)?.[1] ?? '', 'base64').toString();
  if (iguales(recibido, `${usuario}:${password}`)) return next();
  res.set('WWW-Authenticate', 'Basic realm="Documentacion"').status(401).end();
}

const PUBLICO = fileURLToPath(new URL('../public/', import.meta.url));

export function createApp({ db, mail, almacen = crearAlmacen(null), wallet = crearWallet({ wallet: {}, webUrl: config.webUrl }), stripe = crearStripe(null), limites = true }) {
  const app = express();
  app.set('trust proxy', config.trustProxy);

  app.use((req, res, next) => {
    req.id = randomUUID();
    res.set('X-Request-Id', req.id);
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigins, credentials: true }));

  // Icono de la pestaña: lo piden el navegador (/favicon.ico) y la documentación (/favicon.png).
  app.get(['/favicon.ico', '/favicon.png'], (_req, res) => {
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.sendFile('favicon.png', { root: PUBLICO, maxAge: '1d', headers: { 'Cache-Control': 'public, max-age=86400' } });
  });

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/health/db', async (_req, res) => {
    try {
      await db.query('SELECT 1');
    } catch {
      throw new BusinessException('SYS-002');
    }
    res.json({ status: 'ok' });
  });

  if (config.docs.activas) {
    // Quien abre la dirección raíz ve la documentación.
    app.get('/', (_req, res) => res.redirect(302, '/docs'));
    const openapi = documentar(RUTAS, ETIQUETAS);
    app.get('/openapi.json', claveDocs, (_req, res) => res.json(openapi));
    app.use('/docs', claveDocs, cspDocs, apiReference({
      url: '/openapi.json',
      // Versión fija: una publicación nueva en el CDN no cambia lo que carga la página.
      cdn: 'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.88.0',
      pageTitle: 'API de Lealtad · darel',
      favicon: '/favicon.png',
      // Nada de la API debe salir hacia servicios de terceros.
      telemetry: false,
      showDeveloperTools: 'never',
      showToolbar: 'never',
      agent: { disabled: true },
      mcp: { disabled: true },
      withDefaultFonts: false,
      proxyUrl: '',
    }));
  }

  if (limites) {
    app.use(rateLimit({
      windowMs: 60_000,
      limit: 240,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, _res, next) => next(new BusinessException('GEN-004')),
    }));
  }
  // Imágenes del bucket privado, con caché. R2_PUBLIC_URL apunta aquí (https://TU-API/img).
  // Los nombres llevan un UUID nuevo en cada subida, así que la caché puede ser eterna.
  app.get('/img/negocios/:negocioId/:archivo', async (req, res) => {
    const { negocioId, archivo } = req.params;
    if (!/^[0-9a-f-]{36}$/.test(negocioId) || !/^(logo|foto)-[0-9a-f-]{36}\.(png|jpg|webp)$/.test(archivo)) throw new BusinessException('GEN-003');
    const img = await almacen.leer(`negocios/${negocioId}/${archivo}`);
    if (!img) throw new BusinessException('GEN-003');
    res.set({
      'Content-Type': img.tipo,
      'Content-Length': img.tamano,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
    });
    img.cuerpo.pipe(res);
  });

  // Sellos con fecha del pase. La firma evita que alguien pida tarjetas ajenas.
  app.get('/img/sellos/:tarjetaId/:archivo', async (req, res) => {
    const { tarjetaId, archivo } = req.params;
    if (!/^[0-9a-f-]{36}$/.test(tarjetaId) || !iguales(archivo, `${firmaSellos(tarjetaId)}.png`)) throw new BusinessException('GEN-003');
    const datos = await datosSellos(db, tarjetaId);
    if (!datos) throw new BusinessException('GEN-003');
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400', 'Cross-Origin-Resource-Policy': 'cross-origin' });
    res.send(pngSellos(datos));
  });

  // El webhook necesita el cuerpo sin tocar para verificar la firma, así que va antes del JSON.
  app.post('/api/webhooks/stripe', express.raw({ type: 'application/json', limit: '1mb' }), webhookStripe({ db, stripe }));
  app.use(express.json({ limit: '20kb', strict: true }));
  app.use(montar(RUTAS, { db, mail, almacen, wallet, stripe, limites }));

  app.use(() => {
    throw new BusinessException('GEN-003');
  });
  app.use(manejadorDeErrores);

  return app;
}
