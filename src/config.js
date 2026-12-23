const env = process.env;
const produccion = env.NODE_ENV === 'production';
// Quita comillas sobrantes: en algunos paneles (Railway) se guardan como parte del valor.
const lista = (v) => (v || '').split(',').map((s) => s.trim().replace(/^["']+|["']+$/g, '')).filter(Boolean);

// GOOGLE_WALLET_SA_JSON: JSON de la cuenta de servicio, en texto o en base64.
// Alternativa más cómoda: GOOGLE_WALLET_CLIENT_EMAIL y GOOGLE_WALLET_PRIVATE_KEY (con \n literales).
function credencialesGoogle(e) {
  if (!e.GOOGLE_WALLET_ISSUER_ID) return null;
  let cuenta;
  if (e.GOOGLE_WALLET_CLIENT_EMAIL && e.GOOGLE_WALLET_PRIVATE_KEY) {
    cuenta = { client_email: e.GOOGLE_WALLET_CLIENT_EMAIL, private_key: e.GOOGLE_WALLET_PRIVATE_KEY.replace(/\\n/g, '\n') };
  } else if (e.GOOGLE_WALLET_SA_JSON) {
    const crudo = e.GOOGLE_WALLET_SA_JSON.trim();
    cuenta = JSON.parse(crudo.startsWith('{') ? crudo : Buffer.from(crudo, 'base64').toString('utf8'));
  } else return null;
  return { emisor: e.GOOGLE_WALLET_ISSUER_ID, cuenta, logoPorDefecto: e.GOOGLE_WALLET_DEFAULT_LOGO || null };
}

// Una llave mal pegada no debe tumbar toda la API: el wallet queda apagado y el motivo sale en el log.
function credencialesGoogleSeguro(e) {
  try {
    return credencialesGoogle(e);
  } catch (err) {
    console.error(`Google Wallet desactivado: GOOGLE_WALLET_SA_JSON no es un JSON válido (${err.message})`);
    return null;
  }
}

export const config = {
  produccion,
  port: Number(env.PORT) || 3000,
  corsOrigins: lista(env.CORS_ORIGIN),
  webUrl: env.PUBLIC_WEB_URL || 'http://localhost:5173',
  // Dirección pública de la API, para las imágenes que descarga Google. Debe ser https.
  apiUrl: [env.PUBLIC_API_URL, env.R2_PUBLIC_URL, env.RAILWAY_PUBLIC_DOMAIN && `https://${env.RAILWAY_PUBLIC_DOMAIN}`]
    .map((u) => URL.parse(u || ''))
    .find((u) => u?.protocol === 'https:' && !u.hostname.endsWith('.r2.cloudflarestorage.com'))?.origin ?? null,
  secreto: env.APP_SECRET || '',
  trustProxy: Number(env.TRUST_PROXY) || 0,
  docs: {
    activas: env.DOCS_ENABLED ? env.DOCS_ENABLED === 'true' : !produccion,
    usuario: env.DOCS_USER || '',
    password: env.DOCS_PASSWORD || '',
  },
  smtp: env.SMTP_HOST
    ? {
        host: env.SMTP_HOST,
        port: Number(env.SMTP_PORT) || 465,
        secure: env.SMTP_SECURE !== 'false',
        auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
      }
    : null,
  // Cloudflare R2. Sin estas variables la subida de imágenes responde IMG-001.
  r2: (env.R2_ENDPOINT || env.R2_ACCOUNT_ID) && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET && env.R2_PUBLIC_URL
    ? {
        // R2_ENDPOINT (la URL de la API S3 que muestra Cloudflare) tiene prioridad sobre R2_ACCOUNT_ID.
        endpoint: env.R2_ENDPOINT ? env.R2_ENDPOINT.replace(/\/+$/, '') : `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
        accessKeyId: env.R2_ACCESS_KEY_ID,
        secretAccessKey: env.R2_SECRET_ACCESS_KEY,
        bucket: env.R2_BUCKET,
        urlPublica: env.R2_PUBLIC_URL.replace(/\/+$/, ''),
      }
    : null,
  wallet: { google: credencialesGoogleSeguro(env) },
  // Stripe: se activa solo con la llave, el secreto del webhook y los tres precios mensuales.
  stripe: env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && env.STRIPE_PRICE_INICIAL && env.STRIPE_PRICE_CRECE && env.STRIPE_PRICE_PRO
    ? {
        secretKey: env.STRIPE_SECRET_KEY,
        webhookSecret: env.STRIPE_WEBHOOK_SECRET,
        precios: { inicial: env.STRIPE_PRICE_INICIAL, crece: env.STRIPE_PRICE_CRECE, pro: env.STRIPE_PRICE_PRO },
      }
    : null,
  // API de correo de Hostinger por HTTPS (para hosts que bloquean SMTP). Tiene prioridad sobre SMTP.
  hostingerMail: env.HOSTINGER_MAIL_TOKEN && env.HOSTINGER_MAILBOX_ID
    ? { token: env.HOSTINGER_MAIL_TOKEN, mailboxId: env.HOSTINGER_MAILBOX_ID }
    : null,
  mailFrom: env.MAIL_FROM || 'Lealtad darel <no-reply@darel.mx>',
  db: {
    // Con DATABASE_URL (p. ej. Railway) se usa esa cadena; si no, las variables DB_*.
    ...(env.DATABASE_URL
      ? { connectionString: env.DATABASE_URL }
      : {
          host: env.DB_HOST || '127.0.0.1',
          port: Number(env.DB_PORT) || 5432,
          user: env.DB_USER || 'postgres',
          password: env.DB_PASSWORD || '',
          database: env.DB_NAME || 'lealtad',
        }),
    ssl: env.DB_SSL === 'true' ? { rejectUnauthorized: true } : false,
    max: Number(env.DB_POOL_LIMIT) || 10,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10_000,
  },
};

// Mejor no arrancar que arrancar inseguro.
export function validarConfig() {
  const faltas = [];
  if (config.secreto.length < 32) faltas.push('APP_SECRET (mínimo 32 caracteres)');
  if (config.corsOrigins.includes('*')) faltas.push('CORS_ORIGIN no puede ser "*"');
  if (produccion) {
    if (!config.db.connectionString && !config.db.password) faltas.push('DATABASE_URL o DB_PASSWORD');
    if (!config.smtp && !config.hostingerMail) faltas.push('SMTP_HOST o HOSTINGER_MAIL_TOKEN');
    if (!config.corsOrigins.length) faltas.push('CORS_ORIGIN');
    if (config.docs.activas && !(config.docs.usuario && config.docs.password)) faltas.push('DOCS_USER y DOCS_PASSWORD');
  }
  if (faltas.length) throw new Error(`Configuración incompleta: ${faltas.join(', ')}`);
}
