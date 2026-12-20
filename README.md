# API de lealtad (darel)

Node 22 + Express 5 + PostgreSQL 13 o superior.

## Arrancar

```powershell
npm install
```

Copia `.env.example` a `.env` si no existe, y llena `DB_PASSWORD` y `APP_SECRET`.

```powershell
npm run db:migrar
```

```powershell
npm run dev
```

Documentación de cada endpoint: <http://localhost:3000/docs>

Para tener un admin de darel, regístralo como dueño y luego:

```powershell
npm run db:admin -- correo@ejemplo.com
```

## Estructura

```
db/          esquema y bitácora (SQL numerado)
scripts/     migrar y crear admin
src/routes/  un archivo por área; cada endpoint declara validación, permiso y documentación
src/lib/     reglas de sellos y consultas compartidas
src/         errores, seguridad, base de datos y arranque
test/        pruebas
```

## Errores

`{ "error": { "codigo": "TAR-002", "nombre": "SELLO_RECIENTE", "mensaje": "...", "solicitud": "uuid" } }`

El catálogo está en `src/errors.js`. `solicitud` coincide con la cabecera `X-Request-Id` y con los registros del servidor.

## Pruebas

`npm test` corre las reglas de sellos. El recorrido completo necesita un PostgreSQL desechable que acepte al usuario `postgres` sin contraseña, con una base `lealtad_test` (**se vacía**):

```powershell
$env:TEST_DB_PORT = "5544"; npm test
```

## Docker

```powershell
docker build -t lealtad-api .
```

```powershell
docker run --rm --env-file .env -e DB_HOST=host.docker.internal lealtad-api node scripts/db.js migrar
```

```powershell
docker run --rm -p 3000:3000 --env-file .env -e DB_HOST=host.docker.internal lealtad-api
```

## Antes de producción

- `NODE_ENV=production` (cookie `Secure`; exige SMTP, contraseña de base y clave de `/docs`).
- La web y la API en el mismo dominio raíz (la cookie es `SameSite=Strict`).
- Un usuario de PostgreSQL propio para la API, no `postgres`, y respaldos automáticos.
- HTTPS delante de la API y `TRUST_PROXY` según los proxies.
- Los límites de solicitudes viven en memoria: con varias instancias hay que compartirlos.
