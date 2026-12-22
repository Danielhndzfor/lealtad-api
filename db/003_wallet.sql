-- Pases de wallet emitidos y funciones de avisos por paquete.
CREATE TABLE pases_wallet (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tarjeta_id  uuid NOT NULL REFERENCES tarjetas ON DELETE CASCADE,
  plataforma  varchar(10) NOT NULL CHECK (plataforma IN ('google', 'apple')),
  creado_en   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tarjeta_id, plataforma)
);

INSERT INTO permisos (codigo, descripcion, tipo) VALUES
  ('avisos.automaticos', 'Avisos automáticos en el wallet (premio ganado, falta un sello)', 'funcion'),
  ('avisos.campanas', 'Campañas de avisos libres', 'funcion');

-- Inicial: sin avisos. Crece: automáticos. Pro: automáticos y campañas.
INSERT INTO paquete_permisos (paquete_id, permiso_id)
SELECT k.id, p.id FROM paquetes k JOIN permisos p ON
  (k.codigo IN ('crece', 'pro') AND p.codigo = 'avisos.automaticos') OR
  (k.codigo = 'pro' AND p.codigo = 'avisos.campanas');
