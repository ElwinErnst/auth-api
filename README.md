# Sytadel auth-api

Servicio de identidad y directorio multi-tenant: usuarios, tenants, memberships, sesiones y emisión de JWT.

## Qué es (individual)

`auth-api` es un **proveedor de identidad multi-tenant** autocontenido. Por sí solo resuelve:

- registro y login de usuarios con sesiones y refresh token rotation (con detección de reuso)
- passkeys / WebAuthn resistentes a enumeración de cuentas
- modelo tenant → membership → rol (`OWNER` / `ADMIN` / `MEMBER`)
- emisión de JWT tenant-scoped con algoritmo fijado
- un **directorio interno** server-to-server para que otros servicios resuelvan tenants y memberships

Es el único servicio de Sytadel que corre de forma totalmente independiente: solo necesita PostgreSQL. Podés usarlo como el IdP de tu propia app aunque no adoptes el resto de la suite.

## Rol en Sytadel

Dentro de la suite, `auth-api` es la **única fuente de verdad** de `tenants`, `memberships` y roles. Los demás servicios NO tienen foreign keys locales a identidad: la consultan por el directorio interno.

- `zerotrust-api` valida los JWT que emite este servicio y resuelve políticas por tenant
- `vault-api` resuelve tenants/memberships acá antes de tocar datos
- `billing-api` sincroniza entitlements contra este directorio
- `mcp-server` se autentica contra este servicio

Ver la [arquitectura de la suite](../../README.md).

## Responsabilidades

- usuarios, tenants, memberships
- sesiones, refresh token rotation, logout y logout-all
- passkeys / WebAuthn
- emisión de JWT para `zerotrust-api`
- endpoints internos para consulta de tenants y memberships desde otros servicios

## Endpoints principales

- `POST /api/auth/login`
- `POST /api/auth/refresh`
- `POST /api/auth/logout`
- `POST /api/auth/logout-all`
- `GET  /api/auth/me`

## Servidor de autorización OAuth 2.1 (MCP)

`auth-api` también puede ser el servidor de autorización OAuth 2.1 de un
servidor MCP remoto (por ejemplo, para conectar Claude al CRM):
`authorization_code` + PKCE S256, refresh con rotación, registro dinámico de
clientes (RFC 7591) y metadata (RFC 8414). Los tokens salen con el audience
del recurso (ej. `crm-mcp`), nunca con `zerotrust-api`.

- `GET  /.well-known/oauth-authorization-server` (sin prefijo `/api`)
- `POST /api/oauth/register`
- `GET|POST /api/oauth/authorize`
- `POST /api/oauth/token`

Variables: `AUTH_PUBLIC_URL`, `OAUTH_RESOURCES`, `OAUTH_DEFAULT_AUDIENCE`,
`OAUTH_ALLOWED_REDIRECT_URIS`, `OAUTH_CORS_ORIGINS`. Sin `AUTH_PUBLIC_URL`
(fuera de dev) el servidor OAuth queda deshabilitado. Detalles, cómo conectar
el servidor MCP y prueba manual en [docs/oauth.md](./docs/oauth.md).

## Endpoints internos

Pensados para uso server-to-server (protegidos por secreto + HMAC compartido, no para exposición pública):

- `GET /api/internal/tenants/:id`
- `GET /api/internal/memberships/resolve?userId=...&tenantId=...`
- `GET /api/internal/users/:userId/tenants`
- `POST /api/internal/provisioning` — solo para el backend de confianza; recibe `idempotencyKey` en el cuerpo JSON firmado y provisiona una organización, cuenta de facturación, membresías de propietario, vínculo del tenant, aplicación, entorno de producción y cuenta de servicio.
- `GET /api/internal/provisioning/:idempotencyKey` — devuelve el estado recuperable y los identificadores de recursos, sin devolver credenciales.

Los reintentos del mismo solicitante y clave con la misma solicitud devuelven el mismo secreto de cuenta de servicio; reutilizar una clave con datos distintos se rechaza. El secreto se cifra con AES-256-GCM en el registro de provisioning y requiere configurar `AUTH_PROVISIONING_SECRET_ENCRYPTION_KEY` (32 bytes, base64). Mantenga esa clave estable y protegida; rótela únicamente junto con una migración planificada de credenciales cifradas retenidas. Los endpoints públicos de tenants y aplicaciones siguen aplicando sus entitlement habituales.

## Uso standalone

```bash
cp .env.example .env
yarn install
yarn start:dev        # http://localhost:3002/api (dev)
```

Modo producción local:

```bash
yarn build
yarn start:prod
```

Necesita una PostgreSQL alcanzable (`DB_HOST` … `DB_NAME`). Con `AUTH_BOOTSTRAP_DEMO_DATA=true` siembra datos demo locales (ver más abajo). El campo `BILLING_METERING_BASE_URL` es opcional: si no lo apuntás a un billing, la medición queda inactiva sin romper el servicio.

## Uso en la suite

Desde la raíz del meta-repo, `docker compose up --build` lo levanta junto con el resto. En la red interna del compose responde en `http://auth-api:3001/api` (publicado hacia el host en `http://localhost:3002/api`). Los demás servicios lo alcanzan vía `AUTH_DIRECTORY_BASE_URL=http://auth-api:3001/api`.

## Demo seed

Si `AUTH_BOOTSTRAP_DEMO_DATA=true`, al arrancar crea:

- tenant `sentinel-labs`
- user `admin@test.com`
- password `123456`
- membership `OWNER`

Son datos locales, no secretos. No habilitar el bootstrap demo en ningún entorno compartido.

## JWT

- access token: `RS256` con `kid`, claves públicas en `GET /api/.well-known/jwks.json`
- issuer: `auth`
- audience esperada: `zerotrust-api` (los tokens OAuth usan el audience del recurso y `iss = AUTH_PUBLIC_URL`, ver [docs/oauth.md](./docs/oauth.md))
- access token corto + refresh token rotativo con detección de reuso

### Claims del access token

Contrato aditivo (los verificadores deben ignorar claims desconocidos):

| Claim | Tipo | Siempre presente | Descripción |
| --- | --- | --- | --- |
| `sub` | string | sí | id del usuario (o service account) |
| `tenantId` | string | sí | tenant del token |
| `roles` | string[] | sí | roles del membership |
| `sessionId` | string | sí | sesión que emitió el token |
| `actorType` | `user` \| `service_account` | sí | tipo de principal |
| `name` | string | tokens de usuario | nombre para mostrar (OIDC); cae al email si el usuario no tiene nombre cargado |
| `email` | string | tokens de usuario | email del usuario (OIDC) |
| `clientAppId` / `serviceAccountId` / `environmentId` | string | no | contexto de app/entorno cuando aplica |
| `scopes` | string[] | tokens OAuth / máquina | scopes concedidos |
| `clientId` | string | tokens OAuth | cliente OAuth al que se emitió |
| `type` | `access` | sí | discrimina access de refresh |

`name` y `email` (perfil OIDC) permiten a un consumidor resolver `sub` a una identidad legible sin un round-trip al directorio. Son PII en un JWT firmado pero no cifrado: aceptable sobre HTTPS para estos campos. Los tokens de máquina (`service_account`) no llevan perfil.

## Base de datos

- PostgreSQL + TypeORM
- el schema es propiedad de las migraciones: `migrationsRun: true` en el arranque
- `synchronize` está OFF por defecto; `DB_SYNC=true` es sólo para experimentación local descartable, nunca en el stack

## Notas

- si cambia la autoridad de tenants/memberships, este servicio debe seguir siendo el dueño del dato

## Licencia

PolyForm Strict 1.0.0 (source-available, uso no comercial). Ver [LICENSE](./LICENSE).
