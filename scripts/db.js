// npm run db:migrar            crea o actualiza las tablas
// npm run db:admin -- correo   convierte en admin de darel a una cuenta ya registrada
import { config } from '../src/config.js';
import { crearDb } from '../src/db.js';

const [accion, correo] = process.argv.slice(2);
const db = crearDb({ ...config.db, statement_timeout: 0 });
try {
  if (accion === 'migrar') {
    const nuevas = await db.migrar();
    console.log(nuevas.length ? `Aplicado: ${nuevas.join(', ')}` : 'La base ya está al día');
  } else if (accion === 'admin' && correo) {
    const r = await db.query(
      `UPDATE usuarios SET rol_plataforma_id = (SELECT id FROM roles WHERE codigo = 'admin') WHERE correo = lower($1)`,
      [correo],
    );
    console.log(r.rowCount ? 'Listo, ya es admin' : 'No hay una cuenta con ese correo; regístrala primero');
  } else {
    console.log('Uso: db.js migrar | db.js admin <correo>');
    process.exitCode = 1;
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
