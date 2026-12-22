import admin from './admin.js';
import auth from './auth.js';
import escaner from './escaner.js';
import negocio from './negocio.js';
import publico from './publico.js';

export const RUTAS = [...auth, ...negocio, ...escaner, ...publico, ...admin];

export const ETIQUETAS = [
  { name: 'Autenticación', description: 'Registro, sesiones, contraseñas e invitaciones.' },
  { name: 'Negocio', description: 'Perfil del negocio.' },
  { name: 'Programa', description: 'Diseño de la tarjeta, sellos y premios.' },
  { name: 'Suscripción', description: 'Contratar paquete, pago y portal de cobro (Stripe).' },
  { name: 'Equipo', description: 'Personal que usa el escáner.' },
  { name: 'Clientes', description: 'Clientes del negocio.' },
  { name: 'Panel', description: 'Cifras semanales.' },
  { name: 'Escáner', description: 'Lo que usa la app móvil en el mostrador.' },
  { name: 'Cliente', description: 'Flujo público del cliente final: registro, tarjeta y baja.' },
  { name: 'Admin darel', description: 'Negocios, paquetes, suscripciones y bitácora.' },
];
