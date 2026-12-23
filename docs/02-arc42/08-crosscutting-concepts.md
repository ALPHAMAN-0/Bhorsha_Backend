# 8. Crosscutting concepts

This section describes the concepts that apply across the modules: authentication and sessions, authorisation, rate limits, validation, errors, responses, persistence, money, live events, timed jobs, logging, the audit log, configuration, API documentation, idempotency and testing.

## Authentication

- Login takes a phone number and a password. It returns a JWT access token signed with HS256 and the secret in `JWT_ACCESS_SECRET`, and a refresh token. The access token lasts `JWT_ACCESS_TTL` (default 15 minutes). The payload carries the user id, the role and the session id (`bhorsha/src/modules/identity/sessions.service.ts`).
- Each login is a session in the database. The refresh token lasts 30 days, works once, and is stored only as a hash. A logout, a password reset, a deactivation, or a login of the same driver on another device ends the session, and its access token stops working at once. The decision is in [ADR-0009](../04-adr/0009-refresh-token-sessions.md).
- A sign-up and a password reset need a one-time code of 6 digits. It works for 5 minutes and 5 tries, and only a keyed hash of it is stored (`bhorsha/src/modules/identity/otp.service.ts`).
- A wrong phone and a wrong password give the same message. A login for an unknown phone still runs a bcrypt compare, so the timing does not show which phones exist (`bhorsha/src/modules/identity/password.service.ts`).
- Deactivated accounts are refused at login with 403, after the password is checked.
- Development only: with `ALLOW_X_USER_ID` on and `NODE_ENV` not `production`, a request without a token can name its user in an `x-user-id` header. The user is still loaded from the database (`bhorsha/src/common/guards/jwt-auth.guard.ts`). The header is off in the committed defaults and in the Render settings.

## Authorisation

- `JwtAuthGuard` runs first and checks the token. It reloads the user and the session on every request, so a role change, a logout or a deactivation applies at once (`bhorsha/src/modules/identity/jwt.strategy.ts`).
- `RolesGuard` runs second. A route with `@Roles()` is open only to the listed roles. There is no implicit admin pass. A route without `@Roles()` is open to any logged-in user (`bhorsha/src/common/guards/roles.guard.ts`).
- Ownership is checked in the services, not in the guards. Examples: only the owner driver can edit a vehicle, only the passenger or the driver can read a ride, only the struck user can appeal.
- Both guards are registered as global guards with `APP_GUARD` in `bhorsha/src/modules/identity/identity.module.ts`. A route opts out with `@Public()` (`bhorsha/src/common/decorators/public.decorator.ts`).
- The decorators `@CurrentUser()` and `@CurrentUserId()` read the user that the guard set (`bhorsha/src/common/decorators/current-user.decorator.ts`).
- Admin-only routes use `@Roles()` with the admin role: users, driver verification, driver papers and fare rules. Other staff routes, such as payments, zone rules, dispatch offers and SOS alerts, name both staff roles in `@Roles()`. The routes for cases, strikes, the audit log and the request log check `isStaff` or `officer()` inside the handler (`bhorsha/src/modules/trust/cases.controller.ts`, `bhorsha/src/modules/audit/audit-logs.controller.ts`). In the code, support officers and admins are "staff".
- A suspended user can still log in, read, cancel, finish a trip and appeal. Actions such as booking, joining, going online, accepting and offering a route are refused with 403 and the end date (`bhorsha/src/common/suspension.ts`).

## Rate limits

- Logins and one-time codes are limited for each phone and each network. The counts are in PostgreSQL (`bhorsha/src/modules/identity/login-limits.service.ts`).
- Wrong pickup PINs, SOS alerts, chat messages, flood reports, uploads, location updates, socket tickets and tracking links are limited for each user or address. The counts are in the memory of the API process (`bhorsha/src/common/rate-limit/rate-limiter.ts`).
- A request above a limit gets 429 with a `Retry-After` header. The API has no general limit for all routes ([R17](11-risks-and-technical-debt.md)).

## Input validation

- The global `ValidationPipe` uses `whitelist`, `forbidNonWhitelisted` and `transform`. Unknown fields give 400. Errors are turned into a field list by `bhorsha/src/common/filters/validation-exception.factory.ts`.
- DTO classes carry the class-validator rules and the Swagger decorators, for example `bhorsha/src/modules/trips/dto/create-ride.dto.ts`.
- Exception: six trust routes (cases, strikes, appeals) take the body as an untyped object, and the lists of the audit log and the request log take their query the same way. Their checks are written by hand with the helpers in `bhorsha/src/common/input.ts` (for example `jsonBody`, `nonempty` and `positiveId`). `jsonBody` refuses unknown fields, because the global whitelist does not apply to these routes (see [R6](11-risks-and-technical-debt.md)).

## Error handling

- One global filter, `bhorsha/src/common/filters/all-exceptions.filter.ts`, turns every error into one shape: `success` false, an `error` object with `code`, `message` and `details`, and `meta` with a request id.
- HTTP exceptions keep their status. Validation failures become 400 `VALIDATION_FAILED` with the list of fields.
- PostgreSQL errors for unique, foreign key and check violations become 409, with a friendly message picked by constraint name. The map is in `bhorsha/src/common/filters/database-error.map.ts`. Input that the database cannot read, such as an out-of-range number, becomes 400. A deadlock becomes 409 `BUSY`.
- Anything else becomes a generic 500 with no stack trace in the body. The stack goes to the server log.
- The request id is the one that `LoggerMiddleware` gives each request. Every answer also carries it in the `X-Request-Id` header, so a user can quote it to a support officer (`bhorsha/src/common/middleware/logger.middleware.ts`).

## Responses

- `TransformInterceptor` wraps every success in `success`, `message`, `data` and `meta`. A 201 says `Created`. A 204 has no body, and the page of an SOS tracking link goes out as HTML (`bhorsha/src/common/interceptors/transform.interceptor.ts`). The decision is in [ADR-0007](../04-adr/0007-one-response-envelope-and-error-shape.md).
- Lists return a page object with `page`, `limit` and `total` in `meta`. The page size is 1 to 50, with a default of 10 (`bhorsha/src/common/dto/pagination-query.dto.ts`).
- Password hashes are never selected (`select: false` on the column in `bhorsha/src/modules/identity/entities/user.entity.ts`). Response mappers build the output from named fields (`bhorsha/src/modules/identity/user-response.ts`).
- The pickup PIN is returned only to the rider who owns the seat. Staff and drivers do not see it (`bhorsha/src/modules/trips/trip-views.ts`, and the test in `bhorsha/test/all-endpoints.e2e-spec.ts`).
- Riders see the first name, the rating and the number plate of their driver. Co-riders see each other's first name and rating, and so do the rider and the driver of a join request. The list of offers nearby names each driver in the same way. None of these answers holds a phone number.

## Persistence and transactions

- Entities are TypeORM classes that map to existing tables. Column names are set explicitly, for example `full_name` (`bhorsha/src/modules/identity/entities/user.entity.ts`).
- `synchronize` is off. The app does not create or change tables (`bhorsha/src/app.module.ts`). Migrations do that before the start ([ADR-0008](../04-adr/0008-migrations-on-top-of-the-database-image.md)).
- Contested writes use raw SQL inside a transaction. `runInTransaction` and `inTransaction` in `bhorsha/src/common/transaction.ts` start, commit, roll back and release one query runner. The `Tx` helper lets two modules write in one transaction.
- The lock order follows `bhorsha/doc/databaseSQL.md`, section 9.
- Money is `bigint` paisa, read as numbers (`parseInt8`). The conversions are in `bhorsha/src/common/money.ts`.
- The domain model is in [C4 Level 4](../03-c4-model/04-code.md).

## Time and money

- Timestamps are `timestamptz` in UTC. The SOS email shows the time in Asia/Dhaka (`bhorsha/src/modules/safety/safety.service.ts`).
- Money in the API is in Tk, with up to two decimals. Storage is whole paisa. Rounding to the nearest paisa happens once, at input (`bhorsha/src/common/money.ts`).
- Money moves only through the ledger module. The lines of a transfer sum to zero, the same event is never booked twice, and a saved line is never changed ([ADR-0010](../04-adr/0010-double-entry-ledger-with-a-provider-interface.md)).

## Live events

- Socket.IO has three namespaces: `/driver`, `/rider` and `/ops`. The handshake checks the token, or a one-time ticket from `POST /realtime/ticket`, and then the role (`bhorsha/src/modules/realtime/realtime.gateways.ts`).
- The main events are `ride:offer`, `ride:updated`, `join:updated`, `chat:message` and `sos:alert`. The full list is in `bhorsha/README.md`.
- An event goes out after the commit and is not sent again. A client reads the state over REST after a reconnect. Commands stay on REST.
- With `REDIS_URL` several API processes share live positions and events. Without it one process may run ([ADR-0011](../04-adr/0011-pushed-offers-over-sockets-with-optional-redis.md)).

## Timed jobs

- The jobs run inside the API process. `IntervalJob` never runs the same job twice at one time, and it logs an error instead of stopping (`bhorsha/src/common/jobs/interval-job.ts`).
- The jobs move offers (every second), match shared bookings (2 seconds), set silent drivers offline (15 seconds), end handovers (15 seconds), ask about open payments (2 minutes), refund cancelled seats (3 minutes), run the nightly payment check, and delete old sessions, keys, logs and positions.
- Their state is in the database, so a restart loses nothing. While the process is down or asleep, no job runs ([R24](11-risks-and-technical-debt.md)).

## Logging and observability

- Nest's built-in logger is used. `LoggerMiddleware` writes one line for each request, with the method, the path, the status, the time and the request id. `TimingInterceptor` sets an `X-Response-Time` header (`bhorsha/src/common/interceptors/timing.interceptor.ts`). Neither logs the query string, and both mask every part of the path that is not a word or a number, such as the secret of a tracking link (`bhorsha/src/common/http/safe-path.ts`).
- `RequestLogsService` also saves one row for each request in `request_logs` for 90 days, without the body and the query string. Support officers find a request by its id (`bhorsha/src/modules/audit/request-logs.service.ts`).
- The filter logs each 5xx with its stack, and each database error code (`bhorsha/src/common/filters/all-exceptions.filter.ts`).
- No structured logging, no traces and no metrics are in the code. `bhorsha/AGENTS.md` describes an external telemetry service that is not registered in `AppModule`.

## Audit log

- `AuditLogsService.record()` inserts one row into `audit_logs` in the caller's transaction. The row holds the user, the action, the entity, the old and new values, the IP address and the request id (`bhorsha/src/modules/audit/audit-logs.service.ts`).
- The trust module, the password reset and the driver heartbeat call it in the transaction of the change.
- For 55 other write routes, marked with `@Audit()`, `AuditInterceptor` writes the row after the route has succeeded. It removes passwords, tokens, tracking links and PINs, and it does not know the old values (`bhorsha/src/common/interceptors/audit.interceptor.ts`).
- Six write routes leave no audit row (see [R5](11-risks-and-technical-debt.md) and [FR-23](../05-rtm/README.md#functional-requirements)).
- The table is append-only, enforced by a database trigger (`bhorsha/doc/databaseSQL.md`, section 8).

## Configuration

- `validateEnv` checks the settings at start-up: the required ones, the format of the others, and what production needs, such as `TRUST_PROXY` and `CORS_ORIGINS`. It throws one message that lists every problem (`bhorsha/src/config/env.validation.ts`).
- `JWT_ACCESS_SECRET` is read with `getOrThrow` when the JWT module is built, so the app does not start without it (`bhorsha/src/modules/identity/identity.module.ts`).
- The notification client reads the `MAIL_*` settings straight from the process environment. `MAIL_HOST` and `MAIL_PORT` are not part of the validation.

## API documentation

- Swagger is built from the decorators and served at `/api/docs`, with the raw document at `/api/docs-json`. The bearer scheme is applied to every operation, and `@Public()` operations are shown without the lock (`bhorsha/src/common/decorators/public.decorator.ts`).
- The driver routes carry the tag "Driver Domain" and a hint about the development header (`bhorsha/src/common/decorators/api-driver-domain.decorator.ts`).

## Idempotency

- A route marked `@Idempotent()` needs an `Idempotency-Key` header. 17 routes have the mark, for example booking, accept, join requests, payments and handover (`bhorsha/src/common/decorators/idempotency-key.decorator.ts`).
- The first answer is kept for 24 hours and is given again for the same key. The same key with another request gets 422. A repeat while the first request still runs gets 409 (`bhorsha/src/common/interceptors/idempotency.interceptor.ts`, `bhorsha/src/common/idempotency/idempotency.service.ts`).

## Testing approach

Two kinds of test exist. Unit tests use Vitest and need no database. End-to-end tests need the running database with all migrations, and the SOS test needs a local mail server.

| Area | Files |
|---|---|
| Unit tests (Vitest, no database) | 124 `*.spec.ts` files next to the code in `bhorsha/src/`, for example `bhorsha/src/modules/pricing/pricing.service.spec.ts` and `bhorsha/src/common/guards/roles.guard.spec.ts` |
| End-to-end, whole flows (needs the database) | `bhorsha/test/all-endpoints.e2e-spec.ts`, `bhorsha/test/driver-features.e2e-spec.ts`, `bhorsha/test/dispatch.e2e-spec.ts`, `bhorsha/test/payments.e2e-spec.ts`, `bhorsha/test/flood.e2e-spec.ts`, `bhorsha/test/suspensions.e2e-spec.ts`, `bhorsha/test/ride-earnings.e2e-spec.ts`, `bhorsha/test/app.e2e-spec.ts` |
| End-to-end, races and database rules | `bhorsha/test/seat-concurrency-50.e2e-spec.ts`, `bhorsha/test/dispatch-concurrency-50.e2e-spec.ts`, `bhorsha/test/payment-concurrency-50.e2e-spec.ts`, `bhorsha/test/ledger-guards.e2e-spec.ts` |
| Driver app (Vitest) | `driver-app/src/lib/` |

On 2026-12-24 the unit tests of both apps passed at commit `bca80c4`, and the end-to-end tests at commit `504c0bc`. CI runs all of them on every push. The driver app has tests for its logic, but none for its screens. No test measures speed, and the bKash provider is tested only with simulated answers ([R26](11-risks-and-technical-debt.md)).

**Evidence:** `bhorsha/src/modules/identity/`, `bhorsha/src/common/`, `bhorsha/src/modules/trust/`, `bhorsha/src/modules/audit/`, `bhorsha/src/modules/realtime/`, `bhorsha/src/config/env.validation.ts`, `bhorsha/src/app.module.ts`, `bhorsha/test/`
