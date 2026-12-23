---
status: superseded by ADR-0009
date: 2026-11-18
decision-makers: project maintainers
---

# JWT bearer authentication with global guards

## Context and Problem Statement

Clients are a web front end, a mobile app and Swagger for testing. Four roles need different routes. Accounts can be deactivated, and a deactivated account must lose access at once, not when its token expires. The product design asks for phone and password login with bcrypt and short-lived access tokens (root `README.md`, ADR-022 and NFR-07). How should the API authenticate and authorise each request?

## Decision Drivers

* Four roles (rider, driver, admin, support officer) need different routes.
* A deactivated account loses access on the next request.
* Every route is protected by default, so a new route cannot be left open by mistake.

## Considered Options

* Stateless JWT access tokens, checked by two global guards that reload the user
* Server-side sessions in the database
* An access token plus a refresh token with rotation
* A hosted identity provider

## Decision Outcome

Chosen option: "Stateless JWT access tokens, checked by two global guards that reload the user", because deactivation takes effect at once through the user reload, the token carries only the user id and role, and the approach needs no extra tables or services. Login checks the phone and password with bcrypt. It returns a signed JWT (HS256) that lasts 15 minutes by default (`JWT_ACCESS_TTL`). Two global guards run on every request. `JwtAuthGuard` checks the token and loads the user from the database on each call. `RolesGuard` checks the role against `@Roles()`. Routes that are public opt out with `@Public()`.

### Consequences

* Good, because deactivation and role changes take effect on the next request.
* Good, because the guards apply to every route by default. A new route is protected unless it is marked public.
* Good, because the token carries only the user id and role, and the database stays the source of truth.
* Bad, because every authenticated request reads the users table.
* Bad, because a token cannot be revoked before it expires. There is no logout.
* Bad, because after 15 minutes the client must log in again. No refresh token exists.

### Confirmation

`bhorsha/src/modules/identity/identity.module.ts` registers both guards with `APP_GUARD`. `bhorsha/src/modules/identity/jwt.strategy.ts` accepts only HS256. `bhorsha/src/common/guards/jwt-auth.guard.spec.ts` and `bhorsha/src/common/guards/roles.guard.spec.ts` check the guard behaviour.

## Pros and Cons of the Options

### Server-side sessions in the database

* Good, because logout and revocation are immediate.
* Bad, because each request needs a session lookup, and the design needs more tables.
* Not discussed in the repository. The code loads the user on each request anyway, which gives a similar effect for deactivation (inferred).

### Access token plus refresh token with rotation

* Good, because short access tokens come with longer sessions, and reuse can be detected.
* Bad, because it needs more code and tables (`refresh_tokens` and `devices` in the product design).
* Planned in the product design (root `README.md` section 18), but not built in the course release.

### A hosted identity provider

* Good, because the app stores no passwords, and reset flows are built in.
* Bad, because it needs a third-party account and may cost money. Phone-based login is harder to control (inferred).
* Not discussed in the repository. The course release needs free, offline operation (inferred).

## More Information

Backfilled on 2026-12-05 from the code and converted to MADR on 2026-12-06. Evidence: `bhorsha/src/modules/identity/auth.service.ts`, `bhorsha/src/modules/identity/jwt.strategy.ts`, `bhorsha/src/modules/identity/identity.module.ts`, `bhorsha/src/modules/identity/password.service.ts`, `bhorsha/src/common/guards/jwt-auth.guard.ts`, `bhorsha/src/common/guards/roles.guard.ts`, `bhorsha/.env.example`. The JWT package was added on 2026-11-18, and the global guards on 2026-11-19. The original reasoning was not recorded; points marked (inferred) are reconstructed. Known risks: the development header login (`ALLOW_X_USER_ID`) skips the token; it is off by default and in the hosted settings, and it is ignored when `NODE_ENV` is `production`. Login has no rate limit (see [arc42 §11](../02-arc42/11-risks-and-technical-debt.md), R2).
