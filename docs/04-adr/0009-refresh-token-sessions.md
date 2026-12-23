---
status: accepted
date: 2026-12-07
decision-makers: project maintainers
---

# Refresh-token sessions

## Context and Problem Statement

[ADR-0005](0005-jwt-bearer-auth-with-global-guards.md) uses access tokens that nobody can revoke, without a refresh token. A user has to log in again every 15 minutes, a logout is not possible, and one driver account can be used on two phones. The product design asks for refresh tokens that rotate, with detection of a reused token, and for one device per driver (root `README.md`, ADR-022 and FR-ID-3). How should a login last longer and still end at once when it must?

## Decision Drivers

* A user stays logged in without sending the password again.
* A logout, a new password or a deactivation ends the access on the next request.
* A stolen refresh token is noticed.
* A driver is logged in on one device only.

## Considered Options

* Short access tokens that name a session, with refresh tokens that work once
* Longer access tokens without a refresh token
* Session cookies only, without a JWT

## Decision Outcome

Chosen option: "Short access tokens that name a session, with refresh tokens that work once", because the access token stays short, the session can be ended in the database, and a refresh token that comes back a second time shows a theft. Each login is a row in `auth_sessions`. The access token lasts 15 minutes and holds the user id, the role and the session id. The refresh token lasts 30 days, and only its SHA-256 hash is stored. Each refresh returns a new pair of tokens. If a used token comes back, the session ends. A repeat within 30 seconds is accepted, because the first answer may have been lost on the way. When a driver logs in, all other sessions of that driver end.

This record supersedes ADR-0005. The two global guards, bcrypt, HS256 and `@Public()` stay as that record describes them. The token check reads the user and the session in one query.

### Consequences

* Good, because a logout, a new password, a deactivation and a login on another device work on the next request.
* Good, because a stolen refresh token is noticed: the second use of a token ends the session, whoever comes second.
* Good, because the open sockets of an ended session are closed too.
* Bad, because the server keeps a state for each login, in two more tables with an hourly clean-up.
* Bad, because each client must store the refresh token safely and renew the login by itself.

### Confirmation

`bhorsha/src/modules/identity/sessions.service.spec.ts` checks the rotation, the reuse and the one-device rule. `bhorsha/test/all-endpoints.e2e-spec.ts` runs the login, refresh and logout routes against the database.

## Pros and Cons of the Options

### Longer access tokens without a refresh token

* Good, because nothing else is needed.
* Bad, because a stolen token would work for days.

### Session cookies only, without a JWT

* Good, because one id is enough, and the server can end it at any time.
* Bad, because the mobile and socket clients already send a Bearer token (inferred).

## More Information

Evidence: `bhorsha/src/modules/identity/sessions.service.ts`, `bhorsha/src/modules/identity/jwt.strategy.ts`, `bhorsha/src/database/migrations/1796630004000-Sessions.ts`. The sessions were added on 2026-12-07, together with the one-time codes and the login limits. Points marked (inferred) are reconstructed. See [FR-29 in the RTM](../05-rtm/README.md#functional-requirements).
