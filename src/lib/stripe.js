// Cobro de suscripciones con Stripe Billing (Checkout + portal del cliente + webhook).
// Stripe no decide qué incluye cada paquete: solo avisa hasta cuándo está pagado.
import { randomBytes } from 'node:crypto';
import Stripe from 'stripe';
import { BusinessException } from '../errors.js';

export const PAQUETES_DE_PAGO = ['inicial', 'crece', 'pro'];
const MIN_PRUEBA_MS = 2 * 24 * 3600 * 1000 + 3600_000; // Stripe pide al menos 48 h de prueba restante

export function crearStripe(cfg, cliente = null) {
  if (!cfg) {
    const falta = async () => { throw new BusinessException('PAG-001'); };
    return { activo: false, crearCliente: falta, checkout: falta, portal: falta, evento: falta, paqueteDe: () => null };
  }
  const stripe = cliente ?? new Stripe(cfg.secretKey);
  const porPrecio = new Map(Object.entries(cfg.precios).map(([paquete, precio]) => [precio, paquete]));

  // Cualquier falla de Stripe se vuelve PAG-002; el detalle queda en el log, no en la respuesta.
  const protegido = (fn) => async (...args) => {
    try { return await fn(...args); } catch (err) {
      if (err instanceof BusinessException) throw err;
      console.error('Stripe:', err.type ?? '', err.message);
      throw new BusinessException('PAG-002');
    }
  };

  return {
    activo: true,
    paqueteDe: (precioId) => porPrecio.get(precioId) ?? null,
    crearCliente: protegido(({ correo, nombre, negocioId }) => stripe.customers.create({ email: correo, name: nombre, metadata: { negocioId } })),
    checkout: protegido(({ clienteId, paquete, pruebaHasta, urlExito, urlCancelar }) =>
      stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: clienteId,
        line_items: [{ price: cfg.precios[paquete], quantity: 1 }],
        // Si aún le queda prueba gratis, no se cobra hasta que termine.
        ...(pruebaHasta ? { subscription_data: { trial_end: Math.floor(pruebaHasta.getTime() / 1000) } } : {}),
        success_url: urlExito,
        cancel_url: urlCancelar,
        integration_identifier: `darel-lealtad-${Array.from(randomBytes(8), (b) => 'abcdefghijklmnopqrstuvwxyz'[b % 26]).join('')}`,
      })),
    portal: protegido(({ clienteId, urlRegreso }) => stripe.billingPortal.sessions.create({ customer: clienteId, return_url: urlRegreso })),
    /** Verifica la firma del webhook con el cuerpo sin tocar. Lanza si no es de Stripe. */
    evento: async (cuerpo, firma) => stripe.webhooks.constructEvent(cuerpo, firma, cfg.webhookSecret),
  };
}

export const prueba = (suscripcion, ahora = Date.now()) => {
  if (!suscripcion?.esPrueba || !suscripcion.vigente) return null;
  const hasta = new Date(`${suscripcion.venceEn}T23:59:59Z`); // venceEn llega como 'AAAA-MM-DD'
  return hasta.getTime() - ahora >= MIN_PRUEBA_MS ? hasta : null;
};

/**
 * Copia el estado de una suscripción de Stripe a `suscripciones`. Devuelve true si cambió algo.
 * Solo registra suscripciones que cobran (activa o en prueba); un pago atrasado no extiende nada.
 */
export async function aplicarSuscripcion(t, stripe, sub) {
  if (!['active', 'trialing'].includes(sub.status)) return false;
  const item = sub.items.data[0];
  const paquete = stripe.paqueteDe(item.price.id);
  if (!paquete) {
    console.error('Stripe: precio desconocido', item.price.id);
    return false;
  }
  const clienteId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
  const negocio = await t.una('SELECT id, zona_horaria FROM negocios WHERE stripe_customer_id = $1', [clienteId]);
  if (!negocio) return false;
  const finEpoch = sub.status === 'trialing' ? sub.trial_end : item.current_period_end;
  const ultima = await t.una(
    `SELECT s.paquete_id, s.vence_en = (to_timestamp($2) AT TIME ZONE $3)::date AS igual, s.es_prueba
       FROM suscripciones s JOIN paquetes k ON k.id = s.paquete_id
      WHERE s.negocio_id = $1 ORDER BY s.secuencia DESC LIMIT 1`,
    [negocio.id, finEpoch, negocio.zona_horaria],
  );
  const paqueteFila = await t.una('SELECT id FROM paquetes WHERE codigo = $1', [paquete]);
  if (ultima && ultima.paquete_id === paqueteFila.id && ultima.igual && ultima.es_prueba === (sub.status === 'trialing')) {
    await t.query('UPDATE negocios SET stripe_subscription_id = $2 WHERE id = $1', [negocio.id, sub.id]);
    return false;
  }
  await t.query(
    `INSERT INTO suscripciones (negocio_id, paquete_id, vence_en, es_prueba)
     VALUES ($1, $2, (to_timestamp($3) AT TIME ZONE $4)::date, $5)`,
    [negocio.id, paqueteFila.id, finEpoch, negocio.zona_horaria, sub.status === 'trialing'],
  );
  await t.query('UPDATE negocios SET stripe_subscription_id = $2 WHERE id = $1', [negocio.id, sub.id]);
  return true;
}

/** Atiende un evento ya verificado. Cada evento se aplica una sola vez. */
export async function procesarEvento(db, stripe, evento) {
  await db.tx(null, async (t) => {
    const nuevo = await t.una('INSERT INTO eventos_stripe (id, tipo) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id', [evento.id, evento.type]);
    if (!nuevo) return;
    const obj = evento.data.object;
    switch (evento.type) {
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
        await aplicarSuscripcion(t, stripe, obj);
        break;
      case 'invoice.payment_failed':
        console.warn(`Stripe: pago fallido del cliente ${obj.customer}; Stripe reintenta según su configuración`);
        break;
      case 'charge.dispute.created':
      case 'charge.refunded':
        console.warn(`Stripe: ${evento.type} en el cliente ${obj.customer ?? 'desconocido'} (${obj.id}); revisa el Dashboard`);
        break;
      default:
    }
  });
}

/** Manejador del webhook: cuerpo crudo, firma obligatoria, 400 si no es de Stripe, 500 para que Stripe reintente. */
export const webhookStripe = ({ db, stripe }) => async (req, res) => {
  if (!stripe.activo) return res.status(503).end();
  let evento;
  try {
    evento = await stripe.evento(req.body, req.get('stripe-signature') ?? '');
  } catch {
    return res.status(400).end();
  }
  try {
    await procesarEvento(db, stripe, evento);
    return res.status(200).json({ recibido: true });
  } catch (err) {
    console.error('Stripe webhook:', err.message);
    return res.status(500).end();
  }
};
