# ADR-0005: JWT bearer authentication with global guards

**Date**: unknown
**Status**: accepted
**Deciders**: repository maintainers
**Backfilled**: yes, reconstructed from the code on 2026-12-05. The original decision date is unknown; the earliest evidence is the current source tree.

## Context

Clients are a web front end, a mobile app and Swagger for testing. Four roles need different routes. Accounts can be deactivated, and a deactivated account must lose access at once, not when its token expires. The product design asks for phone and password login with bcrypt and short-lived access tokens (root `README.md` ADR-022 and NFR-07).

## Decision

Login checks the phone and password with bcrypt. It returns a signed JWT (HS256) that lasts 15 minutes by default. Two global guards run on every request. `JwtAuthGuard` checks the token and loads the user from the database on each call. `RolesGuard` checks the role against `@Roles()`. Routes that are public opt out with `@Public()`.

## Alternatives Considered

### Alternative 1: Server-side sessions in the database

- **Pros**: Logout and revocation are immediate.
- **Cons**: Every request needs a session lookup, and the design needs more tables.
- **Why not**: Not discussed in the repository. The code loads the user on each request anyway, which gives a similar effect for deactivation. (inferred)

### Alternative 2: Access token plus refresh token with rotation

- **Pros**: Short access tokens with longer sessions. Reuse can be detected.
- **Cons**: More code and tables (`refresh_tokens` and `devices` in the product design).
- **Why not**: Planned in the product design (root `README.md` section 18), but not built in the course release. Listed as future work in the scope section.

### Alternative 3: A hosted identity provider

- **Pros**: No password storage in the app. Built-in reset flows.
- **Cons**: A third-party account and cost. Less control over phone-based login.
- **Why not**: Not discussed in the repository. The course release needs free, offline operation. (inferred)

## Consequences

### Positive

- Deactivation and role changes take effect on the next request.
- Guards apply to every route by default. A new route is protected unless it is marked public.
- The token carries only the user id and role. The database remains the source of truth.

### Negative

- Every authenticated request reads the users table.
- Tokens cannot be revoked before they expire. There is no logout.
- After 15 minutes the client must log in again.

### Risks

- The development header login (`ALLOW_X_USER_ID`) skips the token. It is off by default and in the hosted settings, and it is ignored when `NODE_ENV` is `production`. A mistake in these settings would open the API.
- No rate limit on login (see [11](../architecture/11-risks-and-technical-debt.md), R2).
