# Design: per-app token blinding — settable audience + app-access enforcement

Status: draft — awaiting approval
Date: 2026-12-29
Area: `src/modules/integrations` (ClientApp admin API), `src/modules/auth` (token
issue/verify), `src/modules/app-access` (login enforcement)

## Intent & why

A first-party client app ("Estudios Bíblicos") is migrating off Supabase onto
Sytadel, and some apps are consumed by people external to the org (modelled as
low-privilege tenant members — "Lectura A", see Constraints). Two things must hold
for real per-app isolation:

1. A token issued for app A must not be usable on app B (**audience blinding**).
2. A user must not obtain a token for an app they were never granted access to
   (**app-access enforcement**).

The issuing machinery for (1) half-exists: `client_apps.audience` is read by
`AuthService.resolveAppAudience` and stamped by `TokenService.signAccessToken`, but
there is no way to *set* that audience (not in the DTOs, never written by the
service), so every app's audience is `NULL` and every token falls back to the
shared default (`AUTH_JWT_AUDIENCE` = `zerotrust-api`). For (2), the access
primitive exists (`AppAccessService.hasAccess`) but login never consults it, so any
tenant member can mint a token for any app in the tenant.

This change closes both gaps.

## Goals

- **G1.** `POST`/`PATCH /tenants/:tenantId/client-apps` accept an optional
  `audience` and persist it; `GET`/create/update responses expose it.
- **G2.** A login with `clientAppId` targeting an app that has an audience mints a
  token with that `aud`, accepted by the auth server's own access-guarded endpoints
  immediately, with no env var and no restart, including across multiple instances.
- **G3.** Login rejects (`403`) a `clientAppId` the user has no active
  `app_membership` for. Applies whenever `clientAppId` is passed, independent of
  whether the app has a dedicated audience (access control ≠ token shaping).

## Non-goals

- The system-derived/namespaced audience model (considered and rejected).
- Changing the OAuth 2.1 redirect flow (`/api/oauth/*`).
- Supporting app users with **no** tenant membership ("Lectura B" / true outsiders)
  — explicitly out of scope; the current model requires tenant membership and
  `grant()` forbids outsiders.
- Self-serve registration / password recovery. Flagged as a likely follow-up for
  third-party apps (today user creation is admin-only, `POST /api/users`), but a
  separate feature.
- Consumer-side `aud` enforcement (Estudios Bíblicos checking `aud` matches its
  expected value) — required for the model to work, implemented in that repo.

## Anti-goals (failure even if it "works")

- An app setting `audience` to the default/internal audience and minting tokens the
  internal service trusts.
- Two apps sharing an audience — **across any tenants** — so one app's token is
  accepted by another (defeats blinding).
- A DB value that produces tokens the auth server itself rejects (DB ↔ accepted-set
  split-brain), including the multi-instance variant where one replica is stale.
- A per-request DB query on the token-verification hot path.

## Constraints

- **Deployment:** today a single instance (`render.yaml`, `plan: free`), but the
  acceptance mechanism must not silently break if scaled to replicas (see Decided
  design §2).
- **Membership model ("Lectura A"):** every app user is an active tenant member;
  external people are low-privilege (`MEMBER`) members. `grant()` already enforces
  this. No membership-model changes.
- `AUTH_JWT_ADDITIONAL_AUDIENCES` is **not set in prod** and no app uses the env
  var for a dedicated audience (verified) — so a flat reserved-audience blocklist
  needs no reconciliation/migration.
- `jwt-access.strategy.ts` pins `audience` as a passport-jwt construction option
  (evaluated once); `TokenService.verifyAccessToken` passes the same static array.
  Both must become dynamic.
- Access tokens are RS256, verified against JWKS; `aud` is the discriminator.

## Approaches considered

- **A. Named audience, free-form + guardrails (CHOSEN).** Admin sets the string
  (`estudios-biblicos`); human-readable; safety via blocklist + uniqueness + format
  rule. Typos possible, mitigated by echoing the stored value back.
- **B. System-derived namespaced audience (rejected).** Boolean toggle; server
  computes `app:<id>`. Collision/typo-proof but opaque; the guardrails in A close
  the same holes while keeping the readable name the user wants.
- **C. Minimal, env-driven acceptance (rejected).** Add the field only; acceptance
  stays env-var + redeploy. Leaves the split-brain footgun.

## Decided design

### 1. API surface (`src/modules/integrations`)

- `CreateClientAppDto` / `UpdateClientAppDto`: add optional `audience?: string`.
  Update allows explicit `null` to revoke; a missing field leaves it untouched
  (mirror the existing `=== undefined` guard in `updateClientApp`).
- Validation: trimmed, non-empty, `@MaxLength(255)`, format
  `^[a-z0-9][a-z0-9:_-]{1,254}$`. Reject the configured default audience and every
  value in `jwt.acceptedAudiences` (reserved blocklist).
- **Uniqueness: GLOBAL** (across all tenants), not per-tenant — the verify registry
  is a single tenant-blind set, so a cross-tenant duplicate would break blinding.
  The create/update conflict check queries all tenants; raise `ConflictException`.
- `toClientApp` mapper: add `audience` to the returned shape.
- Service: write `audience` on create and update.

### 2. Dynamic, replica-safe acceptance (`src/modules/auth`)

- A single `AcceptedAudiencesRegistry` (injectable) holding a `Set<string>` =
  `jwt.acceptedAudiences` ∪ every active `client_apps.audience`.
- Loaded once at boot (`onModuleInit`: `SELECT DISTINCT audience FROM client_apps
  WHERE audience IS NOT NULL AND is_active = true`). No per-request query.
- **Invalidation via Postgres LISTEN/NOTIFY**, not the in-process event-emitter:
  a client-app create/update/(de)activate issues `NOTIFY`, every instance LISTENs
  and refreshes. Works on 1 or N instances; registering an audience takes effect
  everywhere without a restart. (Rationale: the in-process emitter only reaches the
  instance that served the write; replicas would stay stale and 401 silently.)
- `TokenService.verifyAccessToken` and `jwt-access.strategy.ts`: stop pinning
  `audience` in the verifier; verify signature/issuer/expiry, then assert
  `payload.aud` is in the registry. Both consult the one registry so they can never
  diverge.

### 3. App-access enforcement at login (`src/modules/auth` + `app-access`)

- In `AuthService.login`, when `dto.clientAppId` is set: after `authenticate()`
  (tenant membership) and before issuing, call
  `AppAccessService.hasAccess(user.id, dto.clientAppId)`; throw `403` if false.
- Applies regardless of whether the app has a dedicated audience.
- Backward-compatible: logins without `clientAppId` (internal, default-audience
  tokens) are unaffected.

### 4. `resolveAppAudience` isActive fix

Filter `isActive: true` when resolving the app's audience, so an inactive app can
never stamp an `aud` the (active-only) registry would instantly reject. An inactive
app falls back to the default audience (consistent with the no-dedicated-audience
case).

### 5. Mutability policy

Changing/clearing an app's audience is allowed; document the blast radius: live
access tokens carry the old `aud` and stop validating once it leaves the registry.
Refresh tokens carry `clientAppId` (the targeted app, not just its audience);
`AuthService.refresh` re-runs `AppAccessService.hasAccess` and re-resolves the
audience via `resolveAppAudience` on every rotation, instead of blindly
re-stamping a stored value. So a revoked app grant fails the next refresh (the
family is revoked), and a changed or cleared audience is picked up fresh on the
next `/api/auth/refresh` — never re-stamped stale. Refresh tokens minted before
this re-check existed carry the older `appAudience`-only shape (no
`clientAppId`): those keep the pre-existing re-stamp-as-stored behavior and age
out naturally within the refresh-token lifetime (7d) as users re-login and
receive `clientAppId`-bearing tokens instead.

## What's left to the builder

- Exact `NOTIFY` channel name/payload and the LISTEN client wiring (a dedicated `pg`
  connection; TypeORM shares a pool — confirm the cleanest hook).
- Registry module placement without a circular dep (`client_apps` repo lives under
  `integrations`; a read-only repository injection or a scoped query is fine).
- `400` vs `409` for reserved-audience rejection.
- Migration: none for schema (`audience` column exists) — confirm.

## Verification obligations (for the plan)

- RED-first: login with a `clientAppId` whose app has `audience` set → token with
  that `aud` → passes `/api/auth/me`.
- Global uniqueness: a second app (any tenant) cannot take the same audience (409).
- Reserved value (`zerotrust-api`/default) rejected.
- A token minted for app A's audience is rejected as app B.
- App-access: login with a `clientAppId` the user lacks `app_membership` for → 403;
  with an active grant → success.
- Differential: apps with `audience = NULL` keep falling back to the default (no
  behavior change for opted-out apps); login without `clientAppId` unchanged.
- Replica-safety: after setting an audience, a second process (simulating a replica)
  that only LISTENs accepts the new `aud` without restart.

## Calls made during design (ratify on review)

- Audience value model: **named free-form + guardrails** (your choice).
- App-access enforcement at login: **in scope** (Opción 2, you confirmed indispensable).
- Membership model: **Lectura A** (app users are tenant members) — no model change.
- Uniqueness: **global**, not per-tenant (my call — closes cross-tenant collision).
- Acceptance freshness: **Postgres LISTEN/NOTIFY**, replica-safe (my call).
- `resolveAppAudience` filters `isActive` (my call).
- No env-var audience migration needed (verified: none in use).

## Risk

Risk: item 2 (security — audience and app-access are the trust boundaries) and item
3 (contract others consume — `zerotrust-api` acceptance, the verify path). The
verify-path and login-enforcement changes are the high-risk core and warrant an
independent verifier before merge.
