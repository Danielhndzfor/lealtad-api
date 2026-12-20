// Validaciones compartidas. Los objetos son estrictos: un campo desconocido se rechaza.
import { z } from 'zod';

export const texto = (max, min = 1) => z.string().trim().min(min).max(max);
export const correo = z.string().trim().toLowerCase().pipe(z.email().max(120)).describe('Correo electrónico');
export const password = z.string().min(10).max(72).describe('Contraseña (10 a 72 caracteres)');
export const codigo = z.string().regex(/^\d{6}$/).describe('Código de 6 dígitos recibido por correo');
export const telefono = z.string().regex(/^\d{10,15}$/).describe('Solo dígitos, 10 a 15');
export const fechaNacimiento = z.iso.date().refine((f) => f > '1900-01-01' && f < new Date().toISOString().slice(0, 10), 'Fecha fuera de rango');
export const acepta = z.literal(true).describe('Acepta el aviso de privacidad y los términos');
export const id = z.object({ id: z.uuid() });
export const slug = z.object({ slug: z.string().regex(/^[a-z0-9-]{1,70}$/).describe('Identificador del negocio en su enlace') });
export const obj = (forma) => z.strictObject(forma);

export const persona = {
  nombres: texto(60),
  apellidos: texto(60),
  telefono,
  fechaNacimiento,
  password,
};

/** Escapa los comodines de LIKE para buscar el texto tal cual. */
export const patron = (q) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

export const EJEMPLO_TARJETA = {
  id: '7b0d6c1e-2a55-4f7e-9d0f-1c2b3a4d5e6f',
  nombre: 'Ana',
  sellos: 3,
  completadas: 1,
  ultimaVisita: '2026-12-14T16:32:00.000Z',
  sellosTotal: 5,
  premios: [{ enSello: 3, descripcion: 'Galleta' }, { enSello: 5, descripcion: 'Café gratis' }],
  proximoPremio: { enSello: 5, descripcion: 'Café gratis', faltan: 2 },
  premiosPendientes: [{ id: '0a1b2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d', descripcion: 'Galleta', ganadoEn: '2026-12-14T16:32:00.000Z' }],
  selloDobleHoy: false,
};
