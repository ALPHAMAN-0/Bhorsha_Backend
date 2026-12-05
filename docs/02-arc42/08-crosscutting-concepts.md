# 8. Crosscutting concepts

This section describes the concepts that apply across the modules: authentication, authorisation, validation, errors, responses, persistence, money, logging, the audit log, configuration, API documentation, idempotency and testing.

## Authentication

- Login takes a phone number and a password. It returns a JWT access token signed with HS256 and the secret in `JWT_ACCESS_SECRET`. The token lasts `JWT_ACCESS_TTL` (default 15 minutes). The payload carries the user id and the role (`bhorsha/src/modules/identity/auth.service.ts`).
- There are no refresh tokens, no device sessions and no logout. A token is valid until it expires.
- A wrong phone and a wrong password give the same message. A login for an unknown phone still runs a bcrypt compare, so the timing does not show which phones exist (`bhorsha/src/modules/identity/password.service.ts`).
- Deactivated accounts are refused at login with 403, after the password is checked.
- Development only: with `ALLOW_X_USER_ID` on and `NODE_ENV` not `production`, a request without a token can name its user in an `x-user-id` header. The user is still loaded from the database (`bhorsha/src/common/guards/jwt-auth.guard.ts`). The header is off in the committed defaults and in the Render settings.

## Authorisation

- `JwtAuthGuard` runs first and checks the token. It reloads the user on every request, so a role change or a deactivation applies at once (`bhorsha/src/common/guards/auth-user.ts`).
- `RolesGuard` runs second. A route with `@Roles()` is open only to the listed roles. There is no implicit admin pass. A route without `@Roles()` is open to any logged-in user (`bhorsha/src/common/guards/roles.guard.ts`).
- Ownership is checked in the services, not in the guards. Examples: only the owner driver can edit a vehicle, only the passenger or the driver can read a ride, only the struck user can appeal.
- Both guards are registered as global guards with `APP_GUARD` in `bhorsha/src/modules/identity/identity.module.ts`. A route opts out with `@Public()` (`bhorsha/src/common/decorators/public.decorator.ts`).
- The decorators `@CurrentUser()` and `@CurrentUserId()` read the user that the guard set (`bhorsha/src/common/decorators/current-user.decorator.ts`).
- Admin-only routes use `@Roles()` with the admin role: users, driver verification and fare rules. The support and admin routes for cases, strikes and the audit log check `isStaff` or `officer()` inside the handler (`bhorsha/src/modules/trust/cases.controller.ts`, `bhorsha/src/modules/audit/audit-logs.controller.ts`). In the code, support officers and admins are "staff".

## Input validation

- The global `ValidationPipe` uses `whitelist`, `forbidNonWhitelisted` and `transform`. Unknown fields give 400. Errors are turned into a field list by `bhorsha/src/common/filters/validation-exception.factory.ts`.
- DTO classes carry the class-validator rules and the Swagger decorators, for example `bhorsha/src/modules/trips/dto/create-ride.dto.ts`.
- Exception: the trust routes (cases, strikes, appeals) take the body as an untyped object, and the audit list route takes its query the same way. Their checks are written by hand with the helpers in `bhorsha/src/common/input.ts` (for example `jsonBody`, `nonempty` and `positiveId`). The global whitelist does not apply to them (see [R6](11-risks-and-technical-debt.md)).

## Error handling

- One global filter, `bhorsha/src/common/filters/all-exceptions.filter.ts`, turns every error into one shape: `success` false, an `error` object with `code`, `message` and `details`, and `meta` with a request id.
- HTTP exceptions keep their status. Validation failures become 400 `VALIDATION_FAILED` with the list of fields.
- PostgreSQL errors for unique, foreign key and check violations become 409, with a friendly message picked by constraint name. The map is in `bhorsha/src/common/filters/database-error.map.ts`. Input that the database cannot read, such as an out-of-range number, becomes 400. A deadlock becomes 409 `BUSY`.
- Anything else becomes a generic 500 with no stack trace in the body. The stack goes to the server log.
- The request id is taken from `request.requestId` if it is set. No middleware sets it, so the filter creates a new id for each error.

## Responses

- `TransformInterceptor` wraps every success in `success`, `message`, `data` and `meta`. A 201 says `Created`. A 204 has no body (`bhorsha/src/common/interceptors/transform.interceptor.ts`). The decision is in [ADR-0007](../04-adr/0007-one-response-envelope-and-error-shape.md).
- Lists return a page object with `page`, `limit` and `total` in `meta`. The page size is 1 to 50, with a default of 10 (`bhorsha/src/common/dto/pagination-query.dto.ts`).
- Password hashes are never selected (`select: false` on the column in `bhorsha/src/modules/identity/entities/user.entity.ts`). Response mappers build the output from named fields (`bhorsha/src/modules/identity/user-response.ts`).
- The pickup PIN is returned only to the rider who owns the seat. Staff and drivers do not see it (`bhorsha/src/modules/trips/trip-views.ts`, and the test in `bhorsha/test/all-endpoints.e2e-spec.ts`).

## Persistence and transactions

- Entities are TypeORM classes that map to existing tables. Column names are set explicitly, for example `full_name` (`bhorsha/src/modules/identity/entities/user.entity.ts`).
- `synchronize` is off. The app does not create or change tables (`bhorsha/src/app.module.ts`).
- Contested writes use raw SQL inside a transaction. `runInTransaction` and `inTransaction` in `bhorsha/src/common/transaction.ts` start, commit, roll back and release one query runner. The `Tx` helper lets two modules write in one transaction.
- The lock order follows `bhorsha/doc/databaseSQL.md`, section 9.
- Money is `bigint` paisa, read as numbers (`parseInt8`). The conversions are in `bhorsha/src/common/money.ts`.
- The domain model is in [C4 Level 4](../03-c4-model/04-code.md).

## Time and money

- Timestamps are `timestamptz` in UTC. The SOS email shows the time in Asia/Dhaka (`bhorsha/src/modules/safety/safety.service.ts`).
- Money in the API is in Tk, with up to two decimals. Storage is whole paisa. Rounding to the nearest paisa happens once, at input (`bhorsha/src/common/money.ts`).

## Logging and observability

- Nest's built-in logger is used. `TimingInterceptor` logs the method, the URL and the duration, and sets an `X-Response-Time` header (`bhorsha/src/common/interceptors/timing.interceptor.ts`).
- The filter logs each 5xx with its stack, and each database error code (`bhorsha/src/common/filters/all-exceptions.filter.ts`).
- No request-id middleware, no structured logging and no tracing are in the code. `bhorsha/AGENTS.md` describes an external telemetry service that is not registered in `AppModule`.

## Audit log

- `AuditLogsService.record()` inserts one row into `audit_logs` in the caller's transaction. The row holds the user, the action, the entity, the old and new values, the IP address and the request id (`bhorsha/src/modules/audit/audit-logs.service.ts`).
- Only the trust module calls it today: cases, strikes and appeals. Users, vehicles, fare rules and rides are not audited (see [R5](11-risks-and-technical-debt.md) and [FR-23](../05-rtm/README.md#functional-requirements)).
- The table is append-only, enforced by a database trigger (`bhorsha/doc/databaseSQL.md`, section 8).

## Configuration

- `validateEnv` checks `PORT`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_NAME` and `DB_SSL` at start-up. It throws one message that lists every problem (`bhorsha/src/config/env.validation.ts`).
- `JWT_ACCESS_SECRET` is read with `getOrThrow` when the JWT module is built, so the app does not start without it (`bhorsha/src/modules/identity/identity.module.ts`).
- The notification client reads the `MAIL_*` settings straight from the process environment. They are not part of the validation.

## API documentation

- Swagger is built from the decorators and served at `/api/docs`, with the raw document at `/api/docs-json`. The bearer scheme is applied to every operation, and `@Public()` operations are shown without the lock (`bhorsha/src/common/decorators/public.decorator.ts`).
- The driver routes carry the tag "Driver Domain" and a hint about the development header (`bhorsha/src/common/decorators/api-driver-domain.decorator.ts`).

## Idempotency

Not active. The `Idempotency-Key` decorator, the idempotency service and the interceptor are empty placeholders for the payments step (`bhorsha/src/common/decorators/idempotency-key.decorator.ts`, `bhorsha/src/common/idempotency/idempotency.service.ts`, `bhorsha/src/common/interceptors/idempotency.interceptor.ts`).

## Testing approach

Two kinds of test exist. Unit tests use Vitest and need no database. End-to-end tests need the running database, and the SOS test needs a local mail server.

| Area | Files |
|---|---|
| Unit tests (Vitest, no database) | `bhorsha/src/modules/identity/auth.service.spec.ts`, `bhorsha/src/modules/identity/users.service.spec.ts`, `bhorsha/src/modules/identity/driver-verification.service.spec.ts`, `bhorsha/src/modules/pricing/pricing.service.spec.ts`, `bhorsha/src/modules/pricing/fare-rules.service.spec.ts`, `bhorsha/src/common/guards/jwt-auth.guard.spec.ts`, `bhorsha/src/common/guards/roles.guard.spec.ts`, `bhorsha/src/common/filters/all-exceptions.filter.spec.ts` |
| End-to-end (needs the database) | `bhorsha/test/all-endpoints.e2e-spec.ts`, `bhorsha/test/seat-concurrency-50.e2e-spec.ts`, `bhorsha/test/rider-lifecycle.e2e-spec.ts`, `bhorsha/test/app.e2e-spec.ts` |
| Placeholders (no real checks yet) | `bhorsha/test/payments.e2e-spec.ts`, `bhorsha/test/payment-concurrency-50.e2e-spec.ts`, `bhorsha/src/modules/ledger/payments.service.spec.ts`, `bhorsha/src/modules/ledger/ledger.service.spec.ts` |

`bhorsha/test/rider-lifecycle.e2e-spec.ts` is out of date. `bhorsha/README.md` says that its tests fail (see [R18](11-risks-and-technical-debt.md)). This review did not run any test. The results above are read from the test files, not from a test run.

**Evidence:** `bhorsha/src/modules/identity/`, `bhorsha/src/common/`, `bhorsha/src/modules/trust/`, `bhorsha/src/modules/audit/`, `bhorsha/src/config/env.validation.ts`, `bhorsha/src/app.module.ts`, `bhorsha/test/`
