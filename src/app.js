import { randomUUID } from 'node:crypto';
import { apiReference } from '@scalar/express-api-reference';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { config } from './config.js';
import { BusinessException, manejadorDeErrores } from './errors.js';
import { documentar, montar } from './http.js';
import { ETIQUETAS, RUTAS } from './routes/index.js';
import { iguales } from './security.js';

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

export function createApp({ db, mail, limites = true }) {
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
    const openapi = documentar(RUTAS, ETIQUETAS);
    app.get('/openapi.json', claveDocs, (_req, res) => res.json(openapi));
    app.use('/docs', claveDocs, cspDocs, apiReference({
      url: '/openapi.json',
      // Versión fija: una publicación nueva en el CDN no cambia lo que carga la página.
      cdn: 'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.88.0',
      pageTitle: 'API de Lealtad · darel',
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
  app.use(express.json({ limit: '20kb', strict: true }));
  app.use(montar(RUTAS, { db, mail, limites }));

  app.use(() => {
    throw new BusinessException('GEN-003');
  });
  app.use(manejadorDeErrores);

  return app;
}
