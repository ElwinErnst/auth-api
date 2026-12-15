# Servidor de autorización OAuth 2.1 (clientes MCP remotos)

`auth-api` puede actuar como **servidor de autorización OAuth 2.1** para que
clientes MCP remotos (por ejemplo Claude en claude.ai) obtengan tokens para un
servidor MCP propio, como el del CRM "CRM Escuela Bíblica".

Implementa lo que pide la
[especificación de autorización de MCP](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization):

- `authorization_code` + **PKCE S256 obligatorio** (OAuth 2.1)
- `refresh_token` con rotación y detección de reuso (la misma de `/auth/refresh`)
- descubrimiento por metadata (RFC 8414)
- registro dinámico de clientes públicos (RFC 7591)
- indicadores de recurso (RFC 8707): el token sale con el *audience* del recurso
- parámetro `iss` en la respuesta de autorización (RFC 9207)

## Endpoints

| Método | Ruta | Descripción |
| --- | --- | --- |
| GET | `/.well-known/oauth-authorization-server` | Metadata RFC 8414. **Fuera** del prefijo `/api`. |
| POST | `/api/oauth/register` | Registro dinámico (JSON). Solo clientes públicos (`token_endpoint_auth_method: "none"`). Límite 10/min por IP. |
| GET | `/api/oauth/authorize` | Valida la solicitud y muestra el formulario de login. |
| POST | `/api/oauth/authorize` | Recibe el formulario; si las credenciales son válidas redirige a `redirect_uri?code=…&state=…&iss=…` (303). Límite 10/min por IP (igual que `/auth/login`). |
| POST | `/api/oauth/token` | `application/x-www-form-urlencoded`. `grant_type=authorization_code` o `refresh_token`. Límite 60/min por IP. |
| GET | `/api/.well-known/jwks.json` | Claves públicas (ya existía). |

Los errores de `register` y `token` usan el formato OAuth
(`{"error": "...", "error_description": "..."}`): `invalid_request`,
`invalid_grant`, `invalid_target`, `invalid_scope`, `unsupported_grant_type`
y `invalid_redirect_uri` / `invalid_client_metadata` con 400; `invalid_client`
con 401.

### Detalles de seguridad

- **Códigos de autorización:** 256 bits aleatorios; en la base solo se guarda
  su SHA-256. Vencen a los 60 s y son de un solo uso: el consumo es un
  `UPDATE … WHERE consumed_at IS NULL` atómico. Si un código ya consumido se
  vuelve a presentar, se rechaza y se **revoca la familia de sesiones**
  emitida con él (evento `OAUTH_CODE_REUSE`).
- **PKCE:** solo `S256`; se valida el formato del verifier (RFC 7636) y la
  comparación es en tiempo constante. Un verifier incorrecto no consume el código.
- **redirect_uri:** coincidencia exacta con lo registrado. Si `client_id` o
  `redirect_uri` no son válidos el error se muestra en pantalla y nunca se
  redirige.
- **Formulario de login:** HTML server-rendered sin scripts; el CSS se habilita
  por hash en el CSP (`default-src 'none'`, `frame-ancestors 'none'`,
  `form-action 'self' <origen del redirect>`). Anti-CSRF por *double submit*
  (cookie `HttpOnly; SameSite=Lax` + campo oculto). Ante credenciales
  inválidas el error es genérico.
- **Audience:** los tokens OAuth se emiten para el audience del recurso (o el
  del cliente) y **nunca** para el audience de primera parte
  (`AUTH_JWT_AUDIENCE`, por defecto `zerotrust-api`). Por eso no sirven en
  `/api/auth/me` ni en `zerotrust-api`. La configuración rechaza mapear un
  recurso a ese audience.
- **Issuer:** los access tokens OAuth llevan `iss = AUTH_PUBLIC_URL` (el
  `issuer` de la metadata, como pide RFC 9068). Los tokens de primera parte
  siguen con `AUTH_JWT_ISSUER`.
- **Refresh:** el refresh token OAuth lleva el `clientId`, audience e issuer
  firmados, así una rotación nunca vuelve al audience por defecto. En
  `/oauth/token` solo se aceptan refresh tokens emitidos para ese mismo
  `client_id` (un refresh de `/auth/login` es `invalid_grant`).
- **Anomalías:** la sesión se crea con la IP/User-Agent del navegador del
  usuario (capturados al autorizar), no con los del backend del cliente.
- **Auditoría:** `OAUTH_CLIENT_REGISTERED` (en una cadena de plataforma con
  tenant `00000000-0000-0000-0000-000000000000`, porque el registro no tiene
  tenant), `OAUTH_CODE_ISSUED`, `OAUTH_TOKEN_ISSUED` y `OAUTH_CODE_REUSE`.

### Claims del access token

```json
{
  "iss": "https://auth.example.com",
  "aud": "crm-mcp",
  "sub": "<userId>",
  "tenantId": "<tenantId>",
  "roles": ["MEMBER"],
  "sessionId": "<sessionId>",
  "actorType": "user",
  "clientId": "<client_id OAuth>",
  "scopes": ["…"],
  "type": "access",
  "iat": 0,
  "exp": 0
}
```

`scopes` aparece solo si el cliente pidió `scope`. Firma RS256 con `kid`
(misma clave que publica el JWKS).

## Variables de entorno

| Variable | Obligatoria | Descripción |
| --- | --- | --- |
| `AUTH_PUBLIC_URL` | Sí (fuera de dev) | Origen público del servicio, sin path: `https://auth.example.com`. Es el `issuer`. Sin ella (y `NODE_ENV` distinto de development/test) el servidor OAuth queda **deshabilitado** (404). En dev el default es `http://localhost:$PORT`. Debe ser https (http solo para localhost). |
| `OAUTH_RESOURCES` | Sí para emitir tokens | JSON `{"<URL del recurso>": "<audience>"}`. Ej.: `{"https://crm.example.com/mcp": "crm-mcp"}`. Las URLs se normalizan (sin barra final). |
| `OAUTH_DEFAULT_AUDIENCE` | No | Audience que se asigna a los clientes registrados y que se usa si la solicitud no trae `resource`. Si no se define y `OAUTH_RESOURCES` tiene un solo audience, se usa ese. |
| `OAUTH_ALLOWED_REDIRECT_URIS` | Recomendada en prod | Lista separada por comas. Si está definida, solo esas URIs exactas se aceptan en el registro. Para Claude: `https://claude.ai/api/mcp/auth_callback,https://claude.com/api/mcp/auth_callback`. |
| `OAUTH_CORS_ORIGINS` | No | Orígenes con CORS en `/api/oauth/token` y `/.well-known/oauth-authorization-server`. Default `https://claude.ai,https://claude.com`. El resto de las rutas mantienen `AUTH_CORS_ORIGINS`. |

Sobre el callback de Claude: la URL vigente es
`https://claude.ai/api/mcp/auth_callback`; Anthropic avisa que podría pasar a
`https://claude.com/api/mcp/auth_callback`, por eso conviene permitir las dos
([documentación de conectores](https://support.claude.com/en/articles/11175166-custom-connectors),
[autenticación de conectores](https://claude.com/docs/connectors/building/authentication)).

### Base de datos

La migración `1788200000000-AddOAuthAuthorizationServer` crea
`oauth_clients` y `oauth_authorization_codes`; corre sola al arrancar
(`migrationsRun: true`) o con `npm run migration:run`.

Los clientes registrados dinámicamente no tienen tenant fijo: el formulario
pide la organización (slug). Para fijar un tenant a un cliente (y ocultar ese
campo), setear `oauth_clients.tenant_id`.

### Rate limiting

Los límites son por IP. `register` y `token` los llama el **backend** del
cliente (los servidores de Claude), que comparte IPs entre usuarios: si hay
muchos usuarios conectándose a la vez, subir esos límites en
`src/modules/oauth/oauth.controller.ts`.

## Cómo conectar el servidor MCP del CRM

El servidor MCP es el *resource server*. Debe:

1. **Publicar la metadata del recurso protegido** (RFC 9728) en
   `https://crm.example.com/.well-known/oauth-protected-resource`
   (si el MCP vive en `/mcp`, también sirve
   `/.well-known/oauth-protected-resource/mcp`):

   ```json
   {
     "resource": "https://crm.example.com/mcp",
     "authorization_servers": ["https://auth.example.com"],
     "bearer_methods_supported": ["header"]
   }
   ```

   `resource` tiene que coincidir con la clave de `OAUTH_RESOURCES` y
   `authorization_servers` con `AUTH_PUBLIC_URL`.

2. **Responder 401 sin token** (o con uno inválido):

   ```
   HTTP/1.1 401 Unauthorized
   WWW-Authenticate: Bearer resource_metadata="https://crm.example.com/.well-known/oauth-protected-resource"
   ```

3. **Validar el JWT** en cada request contra el JWKS
   (`https://auth.example.com/api/.well-known/jwks.json`), con `RS256`,
   `iss = https://auth.example.com` y `aud = crm-mcp`. Ejemplo con
   [`jose`](https://github.com/panva/jose):

   ```ts
   import { createRemoteJWKSet, jwtVerify } from 'jose';

   const JWKS = createRemoteJWKSet(
     new URL('https://auth.example.com/api/.well-known/jwks.json'),
   );

   export async function verify(token: string) {
     const { payload } = await jwtVerify(token, JWKS, {
       issuer: 'https://auth.example.com',
       audience: 'crm-mcp',
       algorithms: ['RS256'],
     });
     if (payload.type !== 'access') throw new Error('invalid token type');
     return payload; // sub, tenantId, roles, clientId…
   }
   ```

   Usar `tenantId` y `roles` del token para autorizar cada herramienta.

4. En Claude: *Settings → Connectors → Add custom connector* con la URL
   `https://crm.example.com/mcp`. Claude descubre el servidor de
   autorización, se registra solo (DCR) y abre el formulario de login.

## Prueba manual (local)

```bash
# 1) Postgres + app
docker compose up -d postgres
export AUTH_BOOTSTRAP_DEMO_DATA=true
export AUTH_PUBLIC_URL=http://localhost:3001
export OAUTH_RESOURCES='{"https://crm.example.com/mcp":"crm-mcp"}'
npm run start:dev

# 2) Metadata
curl -s localhost:3001/.well-known/oauth-authorization-server | jq

# 3) Registrar un cliente
CLIENT_ID=$(curl -s localhost:3001/api/oauth/register \
  -H 'content-type: application/json' \
  -d '{"client_name":"Prueba","redirect_uris":["http://localhost:8765/callback"]}' \
  | jq -r .client_id)

# 4) PKCE
VERIFIER=$(openssl rand -base64 48 | tr -d '=+/\n' | cut -c1-64)
CHALLENGE=$(printf %s "$VERIFIER" | openssl dgst -sha256 -binary | openssl base64 | tr '+/' '-_' | tr -d '=')

# 5) Abrir en el navegador y loguearse (admin@test.com / 123456 / sentinel-labs)
echo "http://localhost:3001/api/oauth/authorize?response_type=code&client_id=$CLIENT_ID&redirect_uri=http://localhost:8765/callback&state=abc&code_challenge=$CHALLENGE&code_challenge_method=S256&resource=https://crm.example.com/mcp"
#    El navegador termina en http://localhost:8765/callback?code=…&state=abc&iss=…
#    (no hace falta que algo escuche ahí: copiar el code de la barra de direcciones)

# 6) Canjear el código (antes de 60 s)
curl -s localhost:3001/api/oauth/token \
  -d grant_type=authorization_code -d client_id=$CLIENT_ID \
  -d redirect_uri=http://localhost:8765/callback \
  -d code_verifier=$VERIFIER -d code=<CODE> | jq

# 7) Refresh
curl -s localhost:3001/api/oauth/token \
  -d grant_type=refresh_token -d client_id=$CLIENT_ID -d refresh_token=<REFRESH> | jq
```

Para un cliente MCP real sin Claude se puede usar el
[MCP Inspector](https://github.com/modelcontextprotocol/inspector) contra el
servidor MCP del CRM.

## Limitaciones conocidas

- Solo clientes públicos (sin `client_secret`) y solo login con contraseña en
  el formulario (no passkeys).
- No hay pantalla de consentimiento separada: al iniciar sesión se autoriza al
  cliente mostrado en el formulario.
- `scope` se acepta y se propaga (`scopes` en el token) pero no hay un
  catálogo de scopes; la autorización fina la hace el servidor MCP con
  `roles`/`tenantId`.
- No hay endpoint de administración de clientes OAuth ni de revocación
  (RFC 7009); `POST /api/auth/logout` con el refresh token revoca la sesión.
- Si dos canjes del mismo código llegan en el mismo instante, el perdedor se
  trata como reuso, pero puede no alcanzar a revocar la sesión del ganador si
  esta todavía no quedó asociada al código.
