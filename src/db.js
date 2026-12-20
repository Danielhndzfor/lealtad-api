import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

// Las fechas sin hora se entregan como texto 'AAAA-MM-DD', sin corrimientos de zona.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

const MIGRACIONES = new URL('../db/', import.meta.url);

export function crearDb(opciones) {
  const pool = new pg.Pool(opciones);
  // Sin esto, una conexión inactiva que se cae tumbaría el proceso.
  pool.on('error', (err) => console.error('Error en el pool de PostgreSQL:', err.message));

  const query = (texto, valores) => pool.query(texto, valores);
  const una = async (texto, valores) => (await pool.query(texto, valores)).rows[0];

  /** Ejecuta `fn` en una transacción y deja registrado quién hace los cambios. */
  async function tx(usuarioId, fn) {
    const cliente = await pool.connect();
    const t = {
      query: (texto, valores) => cliente.query(texto, valores),
      una: async (texto, valores) => (await cliente.query(texto, valores)).rows[0],
    };
    try {
      await cliente.query('BEGIN');
      await cliente.query(`SELECT set_config('app.usuario_id', $1, true)`, [usuarioId ?? '']);
      const resultado = await fn(t);
      await cliente.query('COMMIT');
      return resultado;
    } catch (err) {
      await cliente.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      cliente.release();
    }
  }

  /** Aplica en orden los archivos de db/ que falten. Devuelve sus nombres. */
  async function migrar() {
    const archivos = (await readdir(MIGRACIONES)).filter((f) => f.endsWith('.sql')).sort();
    return tx(null, async (t) => {
      await t.query('SELECT pg_advisory_xact_lock(727274)');
      await t.query('CREATE TABLE IF NOT EXISTS migraciones (nombre text PRIMARY KEY, aplicada_en timestamptz NOT NULL DEFAULT now())');
      const hechas = new Set((await t.query('SELECT nombre FROM migraciones')).rows.map((r) => r.nombre));
      const nuevas = archivos.filter((f) => !hechas.has(f));
      for (const archivo of nuevas) {
        await t.query(await readFile(new URL(archivo, MIGRACIONES), 'utf8'));
        await t.query('INSERT INTO migraciones (nombre) VALUES ($1)', [archivo]);
      }
      return nuevas;
    });
  }

  return { query, una, tx, migrar, end: () => pool.end() };
}
