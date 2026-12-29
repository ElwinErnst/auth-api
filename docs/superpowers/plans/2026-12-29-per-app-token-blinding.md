# Per-App Token Blinding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an admin assign a per-app token audience via the ClientApp API and enforce per-app access at login, so one app's token can't be used on another and no user gets a token for an app they weren't granted.

**Architecture:** Three ordered units. (1) A replica-safe `AcceptedAudiencesRegistry` makes the token-verify path accept the default audience plus any active `client_apps.audience`, refreshed via Postgres LISTEN/NOTIFY — a no-op until audiences exist. (2) The ClientApp admin API becomes able to set/clear a validated, globally-unique `audience` and emits NOTIFY on change. (3) Login enforces `app_membership` for the requested `clientAppId` and stops stamping audiences of inactive apps. Build in this order so the verifier is ready before any audience can be minted.

**Tech Stack:** NestJS 10, TypeORM 0.3 (PostgreSQL / `pg`), `@nestjs/jwt` (RS256), `passport-jwt`, Jest (`tests/jest-unit.json`, `tests/jest-e2e.json --runInBand`).

**Spec:** `docs/superpowers/specs/2026-12-29-client-app-settable-audience-design.md`

**Branch:** create `feat/per-app-token-blinding` off `main` before the first commit.

## Global Constraints

- Audience format: `^[a-z0-9][a-z0-9:_-]{1,254}$`, `@MaxLength(255)`.
- Reserved blocklist: the configured default audience (`AUTH_JWT_AUDIENCE`, today `zerotrust-api`) and every value in `jwt.acceptedAudiences`. An app may never take one of these.
- Audience uniqueness is **global** (across all tenants), compared on the trimmed value.
- Acceptance freshness uses **Postgres LISTEN/NOTIFY**; no per-request DB query on the verify path.
- Backward compatibility: a login without `clientAppId` is unchanged; an app with `audience = NULL` falls back to the default audience.
- Access tokens are RS256, verified against the published public key; `aud` is the discriminator.
- Risk: items 2 (security) and 3 (verify path / `zerotrust-api` acceptance). An independent verifier reviews the branch before merge.

## Review Focus

- **Audience with surrounding whitespace** (`"estudios-biblicos "`): must be trimmed before format, reserved, and uniqueness checks, or it bypasses them → pinned in Task 2.
- **LISTEN connection dropped/closed:** the registry must keep working (reconnect or reload) rather than silently freeze a stale set → pinned in Task 1.
- **Clearing/changing an audience** (`audience: null` or a new value): the old value must leave the accepted set so its live tokens stop validating → pinned in Task 2.
- **Login without `clientAppId`** after enforcement lands: must still succeed unchanged (regression guard) → pinned in Task 3.
- **Token `aud` as array vs string:** `payload.aud` may be `string | string[]`; the registry check must accept when any element is accepted → pinned in Task 1.

---

### Task 1: AcceptedAudiencesRegistry + dynamic verify path

**Files:**
- Create: `src/modules/auth/accepted-audiences.registry.ts`
- Modify: `src/modules/auth/token.service.ts` (`verifyAccessToken`, ~line 150-165)
- Modify: `src/modules/auth/jwt-access.strategy.ts` (drop static `audience`, check in `validate`)
- Modify: `src/modules/auth/auth.module.ts` (provide/wire the registry; export if needed)
- Test: `src/modules/auth/accepted-audiences.registry.spec.ts`, and add cases to `src/modules/auth/token.service.spec.ts`

**Interfaces:**
- Produces: `AcceptedAudiencesRegistry` with
  `isAccepted(aud: string | string[] | undefined): boolean`,
  `refresh(): Promise<void>`, and `onModuleInit()` (boot-load + start LISTEN).
  NOTIFY channel constant `CLIENT_APP_AUDIENCES_CHANGED = 'client_app_audiences_changed'` (exported for Task 2).
- Consumes: `jwt.acceptedAudiences` (config) and the `ClientApp` repository (read-only; `SELECT DISTINCT audience WHERE audience IS NOT NULL AND is_active = true`).

- [ ] **Step 1: Write the failing test** — in `accepted-audiences.registry.spec.ts`: `isAccepted` returns true for a configured default audience, true for an active app audience loaded from the repo, true when one element of a `string[]` aud is accepted, and false for an unknown audience; `refresh()` reflects a newly-added active app audience and drops a removed/deactivated one; an `error`/close event on the (mocked) LISTEN client re-establishes the subscription and re-runs `refresh()` rather than leaving a frozen set.
- [ ] **Step 2: Run it to verify it fails** — `npx jest --config ./tests/jest-unit.json accepted-audiences.registry -v` → FAIL (module not found).
- [ ] **Step 3: Implement `AcceptedAudiencesRegistry`** — in-memory `Set<string>` = `jwt.acceptedAudiences` ∪ active app audiences; `onModuleInit` loads and starts a LISTEN on `CLIENT_APP_AUDIENCES_CHANGED` (dedicated `pg` client from the TypeORM `DataSource`), calling `refresh()` on each notification and on a dropped/errored listen connection re-establishing it. `isAccepted` normalizes `aud` to an array and returns true if any element is in the set.
- [ ] **Step 4: Make verify consult the registry** — in `token.service.ts verifyAccessToken`, remove `audience: this.jwtConfig.acceptedAudiences` from `verifyAsync`, then after the `type` check assert `this.registry.isAccepted(payload.aud)` else throw `UnauthorizedException('Invalid access token')`. In `jwt-access.strategy.ts`, drop the `audience` super() option and assert `registry.isAccepted(payload.aud)` in `validate`, throwing `UnauthorizedException` otherwise.
- [ ] **Step 5: Add verify tests** — in `token.service.spec.ts`: a token with the default aud still verifies; a token whose aud is an active app audience verifies; a token with an unknown aud is rejected.
- [ ] **Step 6: Run the suite** — `npx jest --config ./tests/jest-unit.json auth -v` → PASS.
- [ ] **Step 7: Commit** — `git commit -m "feat(auth): dynamic, replica-safe token audience acceptance"` (Risk: item 3 — verify path).

---

### Task 2: Settable, validated, globally-unique audience on the ClientApp API

**Files:**
- Modify: `src/modules/integrations/dto/create-client-app.dto.ts`
- Modify: `src/modules/integrations/dto/update-client-app.dto.ts`
- Modify: `src/modules/integrations/integrations.service.ts` (`createClientApp` ~l.68, `updateClientApp` ~l.113, `toClientApp` ~l.670; add validation + NOTIFY helpers)
- Test: `src/modules/integrations/integrations.service.spec.ts` (or the existing integrations spec)

**Interfaces:**
- Consumes: `CLIENT_APP_AUDIENCES_CHANGED` from Task 1.
- Produces: `CreateClientAppDto.audience?: string`, `UpdateClientAppDto.audience?: string | null`; `toClientApp` output gains `audience: string | null`.

- [ ] **Step 1: Write the failing tests** — create with a valid `audience` persists and is returned by `toClientApp`; a reserved value (`zerotrust-api` / the default) is rejected (`ConflictException`); a value already used by any app in any tenant is rejected; a surrounding-whitespace value is trimmed before every check (so `"zerotrust-api "` is still rejected and `"estudios-biblicos "` collides with `"estudios-biblicos"`); update with `audience: null` clears it; update to a new value and update-to-null each fire NOTIFY on `CLIENT_APP_AUDIENCES_CHANGED`.
- [ ] **Step 2: Run them to verify they fail** — `npx jest --config ./tests/jest-unit.json integrations -v` → FAIL.
- [ ] **Step 3: Add the DTO fields** — `audience?: string` on create and `audience?: string | null` on update, each `@IsOptional() @IsString() @MaxLength(255) @Matches(/^[a-z0-9][a-z0-9:_-]{1,254}$/)`; update permits explicit `null` to clear.
- [ ] **Step 4: Implement validation + write + NOTIFY** — add `private assertAudienceAssignable(audience: string, exceptAppId?: string)`: trim, reject if in the reserved set (default + `jwt.acceptedAudiences`), reject if `clientAppsRepository.findOne({ where: { audience } })` returns another app (global uniqueness). Write the trimmed `audience` (or `null`) in `createClientApp` and `updateClientApp` (mirror the `=== undefined` partial-update guard). After a successful save that created/changed/cleared an audience, emit `NOTIFY client_app_audiences_changed` via the `DataSource`. Add `audience` to `toClientApp`.
- [ ] **Step 5: Run the suite** — `npx jest --config ./tests/jest-unit.json integrations -v` → PASS.
- [ ] **Step 6: End-to-end check** — add/confirm an e2e (`tests/jest-e2e.json`) where setting an audience via `PATCH` then logging in with that `clientAppId` yields a token that passes `GET /api/auth/me`. Run `npx jest --config ./tests/jest-e2e.json --runInBand` for the affected spec → PASS.
- [ ] **Step 7: Commit** — `git commit -m "feat(integrations): settable per-app token audience with global uniqueness"` (Risk: items 2, 3).

---

### Task 3: Login app-access enforcement + inactive-app audience fix

**Files:**
- Modify: `src/modules/auth/auth.service.ts` (`login` ~l.65, `resolveAppAudience` ~l.49)
- Modify: `src/modules/auth/auth.module.ts` (inject `AppAccessService`; ensure `AppAccessModule` exports it)
- Test: `src/modules/auth/auth.service.spec.ts`

**Interfaces:**
- Consumes: `AppAccessService.hasAccess(userId: string, clientAppId: string): Promise<boolean>` (exists in `src/modules/app-access/app-access.service.ts`).

- [ ] **Step 1: Write the failing tests** — login with a `clientAppId` the user has no active `app_membership` for throws `ForbiddenException` (403); login with an active grant succeeds and stamps the app audience; login with a `clientAppId` for an **inactive** app falls back to the default audience (no app aud stamped); login **without** `clientAppId` succeeds unchanged (regression guard).
- [ ] **Step 2: Run them to verify they fail** — `npx jest --config ./tests/jest-unit.json auth.service -v` → FAIL.
- [ ] **Step 3: Implement** — in `login`, when `dto.clientAppId` is set, after `authenticate()` call `this.appAccessService.hasAccess(user.id, dto.clientAppId)` and throw `ForbiddenException('No access to this app')` if false, before issuing. In `resolveAppAudience`, add `isActive: true` to the `findOne` where so an inactive app resolves to `undefined` (default audience). Wire `AppAccessService` into `AuthModule`.
- [ ] **Step 4: Run the suite** — `npx jest --config ./tests/jest-unit.json auth -v` → PASS.
- [ ] **Step 5: Full suite** — `npx jest --config ./tests/jest-unit.json` and the affected e2e → PASS.
- [ ] **Step 6: Commit** — `git commit -m "feat(auth): enforce per-app access at login and skip inactive-app audiences"` (Risk: item 2).
