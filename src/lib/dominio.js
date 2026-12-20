// Consultas y reglas que usan varias rutas.
import { BusinessException } from '../errors.js';
import { hmac, iguales, nuevoCodigo } from '../security.js';

export async function suscripcionDe(db, negocioId) {
  const s = await db.una(
    `SELECT k.id AS "paqueteId", k.codigo AS paquete, k.max_personal AS "maxPersonal", k.max_clientes AS "maxClientes",
            s.vence_en AS "venceEn", s.es_prueba AS "esPrueba",
            s.vence_en >= (now() AT TIME ZONE n.zona_horaria)::date AS vigente
       FROM suscripciones s
       JOIN paquetes k ON k.id = s.paquete_id
       JOIN negocios n ON n.id = s.negocio_id
      WHERE s.negocio_id = $1 ORDER BY s.secuencia DESC LIMIT 1`,
    [negocioId],
  );
  if (!s) return { vigente: false, funciones: [] };
  const { rows } = await db.query(
    `SELECT p.codigo FROM paquete_permisos pp JOIN permisos p ON p.id = pp.permiso_id WHERE pp.paquete_id = $1 ORDER BY 1`,
    [s.paqueteId],
  );
  const { paqueteId, ...resto } = s;
  return { ...resto, funciones: rows.map((r) => r.codigo) };
}

export function exigirFuncion(suscripcion, funcion) {
  if (!suscripcion.funciones.includes(funcion)) throw new BusinessException('PLAN-001', [{ campo: funcion, problema: 'No incluido en el paquete' }]);
}

export async function versionConPremios(db, versionId) {
  const v = await db.una(`SELECT id, numero, sellos_total AS "sellosTotal" FROM programa_versiones WHERE id = $1`, [versionId]);
  const { rows } = await db.query(`SELECT en_sello AS "enSello", descripcion FROM premios WHERE version_id = $1 ORDER BY en_sello`, [versionId]);
  return { ...v, premios: rows };
}

export async function versionVigente(db, negocioId) {
  const v = await db.una(
    `SELECT v.id FROM programa_versiones v JOIN programas p ON p.id = v.programa_id
      WHERE p.negocio_id = $1 ORDER BY v.numero DESC LIMIT 1`,
    [negocioId],
  );
  return v ? versionConPremios(db, v.id) : null;
}

/** Lo que ven el escáner y el cliente de una tarjeta. */
export async function vistaTarjeta(db, tarjetaId) {
  const t = await db.una(
    `SELECT t.id, t.nombre, t.sellos, t.completadas, t.ultima_visita AS "ultimaVisita", t.version_id,
            extract(dow FROM now() AT TIME ZONE n.zona_horaria)::int = ANY(p.dias_dobles) AS "hoyDoble"
       FROM tarjetas t JOIN negocios n ON n.id = t.negocio_id JOIN programas p ON p.negocio_id = t.negocio_id
      WHERE t.id = $1`,
    [tarjetaId],
  );
  const { version_id, hoyDoble, ...tarjeta } = t;
  const version = await versionConPremios(db, version_id);
  const { rows } = await db.query(
    `SELECT id, descripcion, creado_en AS "ganadoEn" FROM premios_ganados
      WHERE tarjeta_id = $1 AND canje_id IS NULL ORDER BY creado_en`,
    [tarjetaId],
  );
  const proximo = version.premios.find((p) => p.enSello > tarjeta.sellos);
  return {
    ...tarjeta,
    sellosTotal: version.sellosTotal,
    premios: version.premios,
    proximoPremio: proximo ? { ...proximo, faltan: proximo.enSello - tarjeta.sellos } : null,
    premiosPendientes: rows,
    selloDobleHoy: hoyDoble,
  };
}

// ---------- Códigos de un solo uso ----------
const huellaCodigo = (correo, proposito, codigo) => hmac(`${correo}|${proposito}|${codigo}`);

/** Crea y envía un código de 6 dígitos. Máximo 5 por hora para el mismo correo y motivo. */
export async function enviarCodigo({ db, mail }, { correo, proposito, negocioId = null, datos = {}, asunto, minutos = 10, texto }) {
  await db.query(`DELETE FROM codigos_verificacion WHERE vence_en < now() - interval '1 day'`);
  const { n } = await db.una(
    `SELECT count(*)::int AS n FROM codigos_verificacion
      WHERE correo = $1 AND proposito = $2 AND negocio_id IS NOT DISTINCT FROM $3 AND creado_en > now() - interval '1 hour'`,
    [correo, proposito, negocioId],
  );
  if (n >= 5) return;
  const codigo = nuevoCodigo();
  await db.query(
    `INSERT INTO codigos_verificacion (correo, proposito, negocio_id, codigo_hash, datos, vence_en)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6))`,
    [correo, proposito, negocioId, huellaCodigo(correo, proposito, codigo), datos, minutos],
  );
  await mail.enviar({ to: correo, subject: asunto, text: `${texto ? `${texto}\n\n` : ''}Tu código es ${codigo}. Vence pronto y sirve una sola vez. Si no lo pediste, ignora este correo y no lo compartas.` });
}

/** Verifica y consume un código. Cada intento cuenta; al quinto deja de servir. */
export async function consumirCodigo(db, { correo, proposito, negocioId, codigo }) {
  const { rows } = await db.query(
    `UPDATE codigos_verificacion SET intentos = intentos + 1
      WHERE correo = $1 AND proposito = $2 AND ($3::uuid IS NULL OR negocio_id = $3) AND vence_en > now() AND intentos < 5
      RETURNING id, negocio_id AS "negocioId", codigo_hash, datos`,
    [correo, proposito, negocioId ?? null],
  );
  const hallado = rows.find((r) => iguales(r.codigo_hash, huellaCodigo(correo, proposito, codigo)));
  if (!hallado) throw new BusinessException('AUT-005');
  const borrado = await db.query('DELETE FROM codigos_verificacion WHERE id = $1', [hallado.id]);
  if (!borrado.rowCount) throw new BusinessException('AUT-005');
  return hallado;
}
