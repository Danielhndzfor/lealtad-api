-- Cobro con Stripe. La vigencia sigue viviendo en `suscripciones`: Stripe solo la alimenta.
ALTER TABLE negocios
  ADD COLUMN stripe_customer_id varchar(40) UNIQUE,
  ADD COLUMN stripe_subscription_id varchar(40);

-- Eventos de Stripe ya procesados: un reintento no se aplica dos veces.
CREATE TABLE eventos_stripe (
  id         varchar(80) PRIMARY KEY,
  tipo       varchar(80) NOT NULL,
  creado_en  timestamptz NOT NULL DEFAULT now()
);
