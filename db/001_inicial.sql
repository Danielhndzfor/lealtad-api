-- Esquema inicial. Requiere PostgreSQL 13 o superior.
-- Las columnas de auditoría y la bitácora se agregan al final, para todas las tablas.

-- ---------- Acceso ----------
CREATE TABLE roles (
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo  varchar(20) NOT NULL UNIQUE,
  nombre  varchar(40) NOT NULL
);

CREATE TABLE permisos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo      varchar(40) NOT NULL UNIQUE,
  descripcion varchar(120) NOT NULL,
  tipo        varchar(10) NOT NULL CHECK (tipo IN ('menu', 'funcion'))
);

CREATE TABLE rol_permisos (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rol_id     uuid NOT NULL REFERENCES roles ON DELETE CASCADE,
  permiso_id uuid NOT NULL REFERENCES permisos ON DELETE CASCADE,
  UNIQUE (rol_id, permiso_id)
);

CREATE TABLE usuarios (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombres              varchar(60) NOT NULL,
  apellidos            varchar(60) NOT NULL,
  correo               varchar(120) NOT NULL UNIQUE CHECK (correo = lower(correo)),
  telefono             varchar(15) NOT NULL,
  fecha_nacimiento     date NOT NULL,
  hash_password        varchar(100) NOT NULL,
  rol_plataforma_id    uuid REFERENCES roles,
  estado               varchar(10) NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo', 'bloqueado')),
  correo_verificado_en timestamptz NOT NULL,
  ultimo_acceso        timestamptz,
  acepto_en            timestamptz NOT NULL
);

CREATE TABLE negocios (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre       varchar(80) NOT NULL,
  slug         varchar(70) NOT NULL UNIQUE,
  giro         varchar(60) NOT NULL,
  direccion    varchar(200),
  logo_url     varchar(300),
  zona_horaria varchar(40) NOT NULL DEFAULT 'America/Mexico_City',
  estado       varchar(12) NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo', 'suspendido', 'baja'))
);

CREATE TABLE miembros (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid NOT NULL REFERENCES usuarios ON DELETE CASCADE,
  negocio_id uuid NOT NULL REFERENCES negocios ON DELETE CASCADE,
  rol_id     uuid NOT NULL REFERENCES roles,
  activo     boolean NOT NULL DEFAULT true,
  UNIQUE (usuario_id, negocio_id)
);
CREATE INDEX ON miembros (negocio_id);

CREATE TABLE sesiones (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id  uuid NOT NULL REFERENCES usuarios ON DELETE CASCADE,
  negocio_id  uuid REFERENCES negocios ON DELETE CASCADE,
  token_hash  char(64) NOT NULL UNIQUE,
  cliente     varchar(3) NOT NULL CHECK (cliente IN ('web', 'app')),
  dispositivo varchar(200),
  vence_en    timestamptz NOT NULL,
  revocada_en timestamptz
);
CREATE INDEX ON sesiones (usuario_id);

-- Registro de dueño, registro de cliente, invitaciones, recuperación y baja.
CREATE TABLE codigos_verificacion (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  correo      varchar(120) NOT NULL,
  proposito   varchar(12) NOT NULL CHECK (proposito IN ('registro', 'cliente', 'invitacion', 'recuperar', 'baja')),
  negocio_id  uuid REFERENCES negocios ON DELETE CASCADE,
  codigo_hash char(64) NOT NULL,
  datos       jsonb NOT NULL DEFAULT '{}',
  vence_en    timestamptz NOT NULL,
  intentos    smallint NOT NULL DEFAULT 0
);
CREATE INDEX ON codigos_verificacion (correo, proposito);

-- ---------- Paquetes ----------
CREATE TABLE paquetes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo          varchar(20) NOT NULL UNIQUE,
  nombre          varchar(40) NOT NULL,
  precio_centavos integer NOT NULL CHECK (precio_centavos >= 0),
  max_personal    integer NOT NULL CHECK (max_personal >= 0),
  max_clientes    integer CHECK (max_clientes > 0)   -- NULL = sin límite
);

CREATE TABLE paquete_permisos (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  paquete_id uuid NOT NULL REFERENCES paquetes ON DELETE CASCADE,
  permiso_id uuid NOT NULL REFERENCES permisos ON DELETE CASCADE,
  UNIQUE (paquete_id, permiso_id)
);

CREATE TABLE suscripciones (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  secuencia  bigint GENERATED ALWAYS AS IDENTITY,
  negocio_id uuid NOT NULL REFERENCES negocios ON DELETE CASCADE,
  paquete_id uuid NOT NULL REFERENCES paquetes,
  inicia_en  date NOT NULL DEFAULT current_date,
  vence_en   date NOT NULL,
  es_prueba  boolean NOT NULL DEFAULT false
);
CREATE INDEX ON suscripciones (negocio_id, secuencia DESC);

-- ---------- Programa de lealtad ----------
CREATE TABLE programas (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  negocio_id  uuid NOT NULL UNIQUE REFERENCES negocios ON DELETE CASCADE,
  nombre      varchar(60) NOT NULL,
  color_fondo char(7) NOT NULL DEFAULT '#303b65',
  color_texto char(7) NOT NULL DEFAULT '#ffffff',
  icono       varchar(20) NOT NULL DEFAULT 'circulo',
  enlaces     jsonb NOT NULL DEFAULT '{}',
  bienvenida  boolean NOT NULL DEFAULT false,
  dias_dobles smallint[] NOT NULL DEFAULT '{}'       -- 0 = domingo ... 6 = sábado
);

CREATE TABLE programa_versiones (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  programa_id  uuid NOT NULL REFERENCES programas ON DELETE CASCADE,
  numero       integer NOT NULL,
  sellos_total smallint NOT NULL CHECK (sellos_total BETWEEN 3 AND 10),
  UNIQUE (programa_id, numero)
);

CREATE TABLE premios (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id  uuid NOT NULL REFERENCES programa_versiones ON DELETE CASCADE,
  en_sello    smallint NOT NULL CHECK (en_sello BETWEEN 1 AND 10),
  descripcion varchar(80) NOT NULL,
  UNIQUE (version_id, en_sello)
);

-- ---------- Clientes y movimientos ----------
CREATE TABLE clientes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  correo        varchar(120) NOT NULL UNIQUE CHECK (correo = lower(correo)),
  cumpleanos    date,
  verificado_en timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tarjetas (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  negocio_id    uuid NOT NULL REFERENCES negocios ON DELETE CASCADE,
  cliente_id    uuid REFERENCES clientes ON DELETE SET NULL,
  version_id    uuid NOT NULL REFERENCES programa_versiones,
  nombre        varchar(80),                          -- NULL = dada de baja
  sellos        smallint NOT NULL DEFAULT 0 CHECK (sellos >= 0),
  completadas   integer NOT NULL DEFAULT 0 CHECK (completadas >= 0),
  ultima_visita timestamptz,
  qr_token      varchar(40) NOT NULL UNIQUE,
  acceso_hash   char(64) UNIQUE,
  activa        boolean NOT NULL DEFAULT true,
  acepto_en     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (negocio_id, cliente_id)
);
CREATE INDEX ON tarjetas (cliente_id);

CREATE TABLE movimientos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  secuencia    bigint GENERATED ALWAYS AS IDENTITY,
  negocio_id   uuid NOT NULL REFERENCES negocios ON DELETE CASCADE,
  tarjeta_id   uuid NOT NULL REFERENCES tarjetas ON DELETE CASCADE,
  usuario_id   uuid NOT NULL REFERENCES usuarios,
  tipo         varchar(10) NOT NULL CHECK (tipo IN ('sello', 'canje', 'anulacion')),
  motivo       varchar(12) CHECK (motivo IN ('visita', 'bienvenida', 'doble')),
  cantidad     smallint NOT NULL DEFAULT 1,
  operacion_id uuid,
  anula_id     uuid UNIQUE REFERENCES movimientos,
  anterior     jsonb,                                  -- estado de la tarjeta antes, para deshacer
  UNIQUE (negocio_id, operacion_id)
);
CREATE INDEX ON movimientos (tarjeta_id, secuencia DESC);
CREATE INDEX ON movimientos (negocio_id, secuencia DESC);

CREATE TABLE premios_ganados (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tarjeta_id    uuid NOT NULL REFERENCES tarjetas ON DELETE CASCADE,
  movimiento_id uuid NOT NULL REFERENCES movimientos ON DELETE CASCADE,
  canje_id      uuid REFERENCES movimientos,           -- NULL = pendiente
  descripcion   varchar(80) NOT NULL
);
CREATE INDEX ON premios_ganados (tarjeta_id);
CREATE INDEX ON premios_ganados (movimiento_id);

-- Huella cifrada del correo, para dar la bienvenida una sola vez.
CREATE TABLE bienvenidas (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  negocio_id uuid NOT NULL REFERENCES negocios ON DELETE CASCADE,
  huella     char(64) NOT NULL,
  UNIQUE (negocio_id, huella)
);

-- ---------- Auditoría ----------
CREATE TABLE bitacora (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tabla       varchar(40) NOT NULL,
  registro_id varchar(36) NOT NULL,
  accion      varchar(10) NOT NULL,
  antes       jsonb,
  despues     jsonb,
  usuario_id  uuid,
  fecha       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON bitacora (tabla, id DESC);

-- La API fija app.usuario_id dentro de cada transacción.
CREATE FUNCTION fn_sellar_auditoria() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE quien uuid := nullif(current_setting('app.usuario_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.creado_por := quien;
  ELSE
    NEW.creado_en := OLD.creado_en;
    NEW.creado_por := OLD.creado_por;
  END IF;
  NEW.actualizado_en := now();
  NEW.actualizado_por := quien;
  RETURN NEW;
END $$;

-- Los argumentos del trigger son columnas que NO se copian (secretos y datos personales).
CREATE FUNCTION fn_bitacora() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  antes   jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) - coalesce(TG_ARGV, '{}') END;
  despues jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) - coalesce(TG_ARGV, '{}') END;
BEGIN
  INSERT INTO bitacora (tabla, registro_id, accion, antes, despues, usuario_id)
  VALUES (TG_TABLE_NAME, coalesce(despues, antes)->>'id', TG_OP, antes, despues,
          nullif(current_setting('app.usuario_id', true), '')::uuid);
  RETURN NULL;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['roles','permisos','rol_permisos','usuarios','negocios','miembros','sesiones',
    'codigos_verificacion','paquetes','paquete_permisos','suscripciones','programas','programa_versiones',
    'premios','clientes','tarjetas','movimientos','premios_ganados','bienvenidas']
  LOOP
    EXECUTE format('ALTER TABLE %I
      ADD COLUMN creado_en timestamptz NOT NULL DEFAULT now(), ADD COLUMN creado_por uuid,
      ADD COLUMN actualizado_en timestamptz NOT NULL DEFAULT now(), ADD COLUMN actualizado_por uuid', t);
    EXECUTE format('CREATE TRIGGER sellar_auditoria BEFORE INSERT OR UPDATE ON %I
      FOR EACH ROW EXECUTE FUNCTION fn_sellar_auditoria()', t);
  END LOOP;

  -- Sesiones y códigos no van a la bitácora: cambian a cada petición y son secretos.
  FOREACH t IN ARRAY ARRAY['rol_permisos','negocios','miembros','paquetes','paquete_permisos','suscripciones',
    'programas','programa_versiones','premios','movimientos','premios_ganados']
  LOOP
    EXECUTE format('CREATE TRIGGER bitacora AFTER INSERT OR UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION fn_bitacora()', t);
  END LOOP;
END $$;

CREATE TRIGGER bitacora AFTER INSERT OR UPDATE OR DELETE ON usuarios FOR EACH ROW EXECUTE FUNCTION
  fn_bitacora('nombres', 'apellidos', 'correo', 'telefono', 'fecha_nacimiento', 'hash_password');
CREATE TRIGGER bitacora AFTER INSERT OR UPDATE OR DELETE ON clientes FOR EACH ROW EXECUTE FUNCTION
  fn_bitacora('correo', 'cumpleanos');
CREATE TRIGGER bitacora AFTER INSERT OR UPDATE OR DELETE ON tarjetas FOR EACH ROW EXECUTE FUNCTION
  fn_bitacora('nombre', 'qr_token', 'acceso_hash');

-- ---------- Datos iniciales ----------
INSERT INTO roles (codigo, nombre) VALUES
  ('admin', 'Admin darel'), ('dueno', 'Dueño'), ('personal', 'Personal');

INSERT INTO permisos (codigo, descripcion, tipo) VALUES
  ('panel.ver', 'Ver el panel', 'menu'),
  ('programa.editar', 'Diseñar la tarjeta y sus premios', 'menu'),
  ('clientes.ver', 'Ver los clientes del negocio', 'menu'),
  ('equipo.gestionar', 'Invitar y quitar personal', 'menu'),
  ('negocio.editar', 'Configurar el negocio', 'menu'),
  ('escaner.usar', 'Escanear, sellar y canjear', 'menu'),
  ('admin.negocios', 'Administrar negocios y suscripciones', 'menu'),
  ('admin.paquetes', 'Administrar paquetes', 'menu'),
  ('admin.bitacora', 'Consultar la bitácora', 'menu'),
  ('iconos.catalogo', 'Iconos del catálogo darel', 'funcion'),
  ('iconos.propios', 'Iconos propios', 'funcion'),
  ('foto', 'Foto detrás de los sellos', 'funcion'),
  ('enlaces', 'Enlaces en la tarjeta', 'funcion'),
  ('bienvenida', 'Sello de bienvenida', 'funcion'),
  ('sello_doble', 'Sello doble', 'funcion'),
  ('panel.grafica', 'Gráfica de 8 semanas', 'funcion'),
  ('panel.avanzado', 'Clientes frecuentes y ausentes', 'funcion'),
  ('sin_marca', 'Quitar "Hecho con darel"', 'funcion');

INSERT INTO rol_permisos (rol_id, permiso_id)
SELECT r.id, p.id FROM roles r JOIN permisos p ON p.tipo = 'menu' AND (
  (r.codigo = 'admin' AND p.codigo LIKE 'admin.%') OR
  (r.codigo = 'dueno' AND p.codigo NOT LIKE 'admin.%') OR
  (r.codigo = 'personal' AND p.codigo = 'escaner.usar'));

INSERT INTO paquetes (codigo, nombre, precio_centavos, max_personal, max_clientes) VALUES
  ('inicial', 'Inicial', 14900, 1, 200),
  ('crece', 'Crece', 29900, 5, 1000),
  ('pro', 'Pro', 49900, 15, NULL);

INSERT INTO paquete_permisos (paquete_id, permiso_id)
SELECT k.id, p.id FROM paquetes k JOIN permisos p ON p.tipo = 'funcion' AND (
  k.codigo = 'pro' OR
  (k.codigo = 'crece' AND p.codigo IN ('iconos.catalogo', 'foto', 'enlaces', 'bienvenida', 'panel.grafica')));
