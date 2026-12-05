# 8. Crosscutting concepts

## Authentication

- Login takes a phone number and password. It returns a JWT access token signed with HS256 and the secret in `JWT_ACCESS_SECRET`. The token lasts `JWT_ACCESS_TTL` (default 15 minutes). The payload carries the user id and role (`bhorsha/src/modules/identity/auth.service.ts`).
- There are no refresh tokens, no device sessions and no logout. A token is valid until it expires.
- Wrong phone and wrong password give the same message. A login for an unknown phone still runs a bcrypt compare, so timing does not reveal which phones exist (`bhorsha/src/modules/identity/password.service.ts`).
- Deactivated accounts are refused at login with 403 after the password is checked.
- Development only: with `ALLOW_X_USER_ID` on and `NODE_ENV` not `production`, a request without a token can name its user in an `x-user-id` header. The user is still loaded from the database (`bhorsha/src/common/guards/jwt-auth.guard.ts`). The `x-user-id` header is off in the committed defaults and in the Render settings.

## Authorization

- `JwtAuthGuard` runs first and checks the token. It reloads the user on every request, so a role change or deactivation applies at once (`bhorsha/src/common/guards/auth-user.ts`).
- `RolesGuard` runs second. A route with `@Roles()` is open only to the listed roles. There is no implicit admin pass. A route without `@Roles()` is open to any logged-in user (`bhorsha/src/common/guards/roles.guard.ts`).
- Ownership is checked in services, not by guards. Examples: only the owner driver can edit a vehicle, only the passenger or driver can read a ride, only the struck user can appeal.
- Both guards are registered as global guards with `APP_GUARD` in `bhorsha/src/modules/identity/identity.module.ts`. Routes opt out with `@Public()` (`bhorsha/src/common/decorators/public.decorator.ts`).
- The decorators `@CurrentUser()` and `@CurrentUserId()` read the user set by the guard (`bhorsha/src/common/decorators/current-user.decorator.ts`).

Route roles, from the controllers: admin-only routes use `@Roles()` with the admin role (users, driver verification, fare rules). The support and admin routes check `isStaff` or `officer()` inside their handlers (`bhorsha/src/modules/trust/cases.controller.ts`, `bhorsha/src/modules/audit/audit-logs.controller.ts`). Support officers and admins are "staff" in the code.

## Input validation

- The global `ValidationPipe` uses `whitelist`, `forbidNonWhitelisted` and `transform`. Unknown fields give 400. Errors are turned into a field list by `bhorsha/src/common/filters/validation-exception.factory.ts`.
- DTO classes carry class-validator rules and Swagger decorators, for example `bhorsha/src/modules/trips/dto/create-ride.dto.ts`.
- Exception: the trust routes (cases, strikes, appeals) take the body as an untyped object. The audit list route takes its query the same way. Their checks are written by hand with the helpers in `bhorsha/src/common/input.ts` (for example `jsonBody`, `nonempty` and `positiveId`). The global whitelist does not apply to them. See [11](11-risks-and-technical-debt.md).

## Error handling

- One global filter, `bhorsha/src/common/filters/all-exceptions.filter.ts`, turns every error into one shape: `success` false, an `error` object with `code`, `message` and `details`, and `meta` with a request id.
- HTTP exceptions keep their status. Validation failures become 400 `VALIDATION_FAILED` with a list of fields.
- PostgreSQL errors for unique, foreign key and check violations become 409, with a friendly message picked by constraint name. The map is in `bhorsha/src/common/filters/database-error.map.ts`. Input the database cannot read, such as an out-of-range number, becomes 400.
- Anything else becomes a generic 500 with no stack trace in the body. The stack goes to the server log.
- The request id is taken from `request.requestId` if set. No middleware sets it, so the filter creates a new one for each error.

## Responses

- `TransformInterceptor` wraps every success in `success`, `message`, `data` and `meta`. A 201 says `Created`. A 204 has no body (`bhorsha/src/common/interceptors/transform.interceptor.ts`).
- Lists return a page object with `page`, `limit` and `total` in `meta`. The page size is 1 to 50, default 10 (`bhorsha/src/common/dto/pagination-query.dto.ts`).
- Password hashes are never selected (`select: false` on the column in `bhorsha/src/modules/identity/entities/user.entity.ts`). Response mappers build the output from named fields (`bhorsha/src/modules/identity/user-response.ts`).

## Persistence and transactions

- Entities are TypeORM classes that map to existing tables. Column names are set explicitly, for example `full_name` (`bhorsha/src/modules/identity/entities/user.entity.ts`).
- `synchronize` is off. Tables are not created by the app (`bhorsha/src/app.module.ts`).
- Contested writes use raw SQL inside a transaction. `runInTransaction` and `inTransaction` in `bhorsha/src/common/transaction.ts` start, commit, roll back and release one query runner. The `Tx` helper lets two modules write in one transaction.
- Lock order follows `bhorsha/doc/databaseSQL.md` section 9.
- Money is `bigint` paisa, read as numbers (`parseInt8`). Conversions are in `bhorsha/src/common/money.ts`.

## Time and money

- Timestamps are `timestamptz` in UTC. The SOS email shows the time in Asia/Dhaka (`bhorsha/src/modules/safety/safety.service.ts`).
- Money in the API is in Tk, with up to two decimals. Storage is whole paisa. Rounding to the nearest paisa happens once, at input (`bhorsha/src/common/money.ts`).

## Logging and observability

- Nest's built-in logger is used. `TimingInterceptor` logs method, URL and duration, and sets an `X-Response-Time` header (`bhorsha/src/common/interceptors/timing.interceptor.ts`).
- The filter logs each 5xx with its stack and each database error code (`bhorsha/src/common/filters/all-exceptions.filter.ts`).
- No request-id middleware, no structured logging and no tracing are in the code. `bhorsha/AGENTS.md` describes an external telemetry service that is not yet registered in `AppModule`.

## Audit log

- `AuditLogsService.record()` inserts one row into `audit_logs` in the caller's transaction, with the user, action, entity, old and new values, IP and request id (`bhorsha/src/modules/audit/audit-logs.service.ts`).
- Only the trust module calls it today: cases, strikes and appeals. Users, vehicles, fare rules and rides are not audited. See [11](11-risks-and-technical-debt.md).
- The table is append-only, enforced by a database trigger (`bhorsha/doc/databaseSQL.md` section 8).

## Configuration

- `validateEnv` checks `PORT`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_NAME` and `DB_SSL` at start-up and throws one message listing every problem (`bhorsha/src/config/env.validation.ts`).
- `JWT_ACCESS_SECRET` is read with `getOrThrow` when the JWT module is built, so the app will not start without it (`bhorsha/src/modules/identity/identity.module.ts`).
- The notification client reads `MAIL_*` straight from `process.env`. It is not part of the validation.

## Documentation of the API

- Swagger is built from the decorators and served at /api/docs. The bearer scheme is applied to every operation, and `@Public()` operations are shown without the lock (`bhorsha/src/common/decorators/public.decorator.ts`).
- The driver routes carry the tag "Driver Domain" and a development header hint (`bhorsha/src/common/decorators/api-driver-domain.decorator.ts`).

## Idempotency

Not active. The `Idempotency-Key` decorator, the idempotency service and the interceptor are empty placeholders for the payments step (`bhorsha/src/common/decorators/idempotency-key.decorator.ts`, `bhorsha/src/common/idempotency/idempotency.service.ts`, `bhorsha/src/common/interceptors/idempotency.interceptor.ts`).

## Internationalisation

Not applicable: messages and Swagger text are in English only, and no translation library is used in the code.
