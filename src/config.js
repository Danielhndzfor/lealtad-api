const env = process.env;
const produccion = env.NODE_ENV === 'production';
const lista = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);

export const config = {
  produccion,
  port: Number(env.PORT) || 3000,
  corsOrigins: lista(env.CORS_ORIGIN),
  webUrl: env.PUBLIC_WEB_URL || 'http://localhost:5173',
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
    if (!config.smtp) faltas.push('SMTP_HOST');
    if (!config.corsOrigins.length) faltas.push('CORS_ORIGIN');
    if (config.docs.activas && !(config.docs.usuario && config.docs.password)) faltas.push('DOCS_USER y DOCS_PASSWORD');
  }
  if (faltas.length) throw new Error(`Configuración incompleta: ${faltas.join(', ')}`);
}
