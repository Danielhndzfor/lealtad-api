import { createApp } from './app.js';
import { config, validarConfig } from './config.js';
import { crearDb } from './db.js';
import { crearAlmacen } from './lib/almacen.js';
import { crearStripe } from './lib/stripe.js';
import { crearWallet } from './lib/wallet.js';
import { crearMail } from './mail.js';

validarConfig();
const db = crearDb(config.db);
const mail = crearMail(config);
mail.verificar();
const server = createApp({ db, mail, almacen: crearAlmacen(config.r2), wallet: crearWallet(config), stripe: crearStripe(config.stripe) }).listen(config.port, (err) => {
  if (err) throw err;
  console.log(`API de lealtad en http://localhost:${config.port}${config.docs.activas ? ' · documentación en /docs' : ''}`);
});
// Corta conexiones lentas a propósito (slowloris).
server.requestTimeout = 30_000;
server.headersTimeout = 15_000;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close(async () => {
      await db.end();
      process.exit(0);
    });
    server.closeIdleConnections();
  });
}
