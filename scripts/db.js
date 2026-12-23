// npm run db:migrar            crea o actualiza las tablas
// npm run db:admin -- correo   convierte en admin de darel a una cuenta ya registrada
// npm run db:admin -- correo contraseña   además la crea si no existe (sin código por correo)
import { config } from '../src/config.js';
import { crearDb } from '../src/db.js';
import { hashPassword } from '../src/security.js';

const [accion, correo, contrasena] = process.argv.slice(2);
const db = crearDb({ ...config.db, statement_timeout: 0 });
try {
  if (accion === 'migrar') {
    const nuevas = await db.migrar();
    console.log(nuevas.length ? `Aplicado: ${nuevas.join(', ')}` : 'La base ya está al día');
  } else if (accion === 'admin' && correo && contrasena) {
    if (contrasena.length < 10 || contrasena.length > 72) throw new Error('La contraseña debe tener de 10 a 72 caracteres');
    const r = await db.query(
      `INSERT INTO usuarios (nombres, apellidos, correo, telefono, fecha_nacimiento, hash_password, rol_plataforma_id, correo_verificado_en, acepto_en)
       SELECT 'Admin', 'darel', lower($1), '0000000000', '1990-01-01', $2, id, now(), now() FROM roles WHERE codigo = 'admin'
       ON CONFLICT (correo) DO UPDATE SET rol_plataforma_id = EXCLUDED.rol_plataforma_id, hash_password = EXCLUDED.hash_password`,
      [correo, await hashPassword(contrasena)],
    );
    if (!r.rowCount) throw new Error('No existe el rol admin: corre primero npm run db:migrar');
    console.log(`Listo: ${correo.toLowerCase()} es admin`);
  } else if (accion === 'admin' && correo) {
    const r = await db.query(
      `UPDATE usuarios SET rol_plataforma_id = (SELECT id FROM roles WHERE codigo = 'admin') WHERE correo = lower($1)`,
      [correo],
    );
    console.log(r.rowCount ? 'Listo, ya es admin' : 'No hay una cuenta con ese correo; regístrala primero');
  } else {
    console.log('Uso: db.js migrar | db.js admin <correo> [contraseña]');
    process.exitCode = 1;
  }
} catch (err) {
  console.error(`Error: ${err.message || err.code}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
