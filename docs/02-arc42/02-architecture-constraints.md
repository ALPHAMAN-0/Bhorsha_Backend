# 2. Architecture constraints

This section lists the constraints the architecture must respect: the technical ones, the course context, and the coding conventions that the code follows.

## Technical constraints

| Constraint | Background and evidence |
|---|---|
| Node.js 20.19 or later, 22.13 or later, or 24.11 or later (TypeORM 1.x needs one of these). Render runs Node.js 22 | `bhorsha/README.md` (quick start); `render.yaml` (`NODE_VERSION` 22) |
| pnpm for packages; Vitest for tests; oxlint for linting; Prettier for formatting | `bhorsha/package.json`, `bhorsha/.oxlintrc.json`, `bhorsha/.prettierrc` |
| TypeScript 6 with ES modules (`"type": "module"`) | `bhorsha/package.json`, `bhorsha/tsconfig.json` |
| NestJS 12 on the Express platform, with `@nestjs/typeorm` 12 and `@nestjs/jwt` 12 | `bhorsha/package.json` |
| Driver app: Next.js 16 with React 19, built as static files. It has no server of its own, so it holds no secret | `driver-app/package.json`, `driver-app/next.config.ts` |
| PostgreSQL 16 in Docker. The base schema and the demo data come from a pinned image, set with `DB_IMAGE`. The newer tables come from the migrations in this repository | `bhorsha/docker-compose.yml`, `bhorsha/.env.example`, `bhorsha/doc/databaseSQL.md`, `bhorsha/src/database/migrations/` |
| TypeORM 1.x with `synchronize` off. The running API never changes the schema. `pnpm migration:run` does it before the start, and the API does not work without it | `bhorsha/src/app.module.ts`, `bhorsha/src/database/data-source.ts`, `bhorsha/package.json` |
| bcrypt for password hashes (cost `BCRYPT_ROUNDS`, default 12) | `bhorsha/package.json`, `bhorsha/src/modules/identity/password.service.ts` |
| No PostGIS. Locations are plain latitude and longitude | root `README.md`, section 4 (in this repository's copy of the design) |
| Redis is optional (`REDIS_URL`). Without it, live locations and socket tickets are in memory and only one API process may run | `bhorsha/src/modules/realtime/realtime.module.ts`, `bhorsha/src/modules/realtime/realtime-io.adapter.ts` |
| No push notifications and no map, route or traffic service. Distances are straight lines and travel times come from fixed speeds | `bhorsha/package.json` (no such library), `bhorsha/src/modules/pricing/travel-time.ts`, `bhorsha/src/modules/flood/route-planner.ts` |
| Payments go through a provider interface: bKash, or a fake provider for demos. Production refuses the fake one unless `ALLOW_FAKE_PAYMENTS=true` | `bhorsha/src/modules/ledger/providers/`, `bhorsha/src/config/env.validation.ts` |
| Hosted demo on free plans: a Render web service and a Neon Postgres database | `render.yaml`, `bhorsha/doc/DEPLOY.md` |
| Email goes by SMTP or by the HTTP API of Resend (`MAIL_PROVIDER`), because Render's free plan blocks SMTP. Mailpit catches the emails locally. The SMTP client has no TLS and no login | `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/docker-compose.yml`, `render.yaml` |

## Organisational constraints

| Constraint | Background and evidence |
|---|---|
| Course deliverable with a due date (19 November 2026) and a backend-only scope | Root `README.md`, section 26 |
| One role per team member. Each person builds and tests the endpoints of their own role | Root `README.md`, sections 1 and 26 |
| Scope is limited to what the report needs. Future work starts after that | Root `README.md`, section 26 ("Future work") |
| The repository holds two separate apps, the API in `bhorsha/` and the driver app in `driver-app/`. It is not a Turborepo monorepo. The root README describes a wider layout | Root `README.md`, sections 4 and 9 |

## Conventions the code follows

- All routes sit under the global prefix `api/v1` (`bhorsha/src/app.setup.ts`).
- A request body is a class-validator DTO. The global `ValidationPipe` uses `whitelist` and `forbidNonWhitelisted` (`bhorsha/src/app.setup.ts`). Six routes of the trust module are the exception ([R6](11-risks-and-technical-debt.md)).
- Every error leaves through one global exception filter (`bhorsha/src/common/filters/all-exceptions.filter.ts`). See [ADR-0007](../04-adr/0007-one-response-envelope-and-error-shape.md).
- A module owns its tables. Another module reaches them through an exported service (`bhorsha/src/modules/trips/trips.module.ts`, `bhorsha/src/modules/sharing/sharing.module.ts`). [Section 5](05-building-block-view.md) lists the places that write another module's table.
- Route order matters. `DriverRidesController` is registered before `RidesController`, so that `GET /rides/open` is not caught by `GET /rides/:id` (`bhorsha/src/modules/trips/trips.module.ts`).
- Environment variables are checked at start-up. The app does not start with a missing or wrong value (`bhorsha/src/config/env.validation.ts`).
- The committed `bhorsha/.env.example` holds local values and placeholders only. Real values stay in a git-ignored `.env`, the hosting dashboard or the Render settings. The root `.gitignore` ignores `.env`.

## Legal and regulatory drivers

The root `README.md` (section 3) lists the rules that shape the design: the ride-sharing guidelines, the taxi fare limits, and the payments law. The code applies these parts directly: each fare is capped at the legal ceiling stored in the `fare_rules` table (`bhorsha/src/modules/pricing/pricing.service.ts`), staff can enter an official ban on a vehicle type in an area as a zone rule (`bhorsha/src/modules/flood/zone-rules.service.ts`), the positions of a trip are saved (`bhorsha/src/modules/realtime/location.service.ts`), and a rider can pay through bKash while the ledger only records what riders, drivers and the platform owe each other (`bhorsha/src/modules/ledger/accounts.ts`). Rules for the company, such as licences and offices, are outside the code. The figures and sources in the root README are not re-checked here.

**Evidence:** `bhorsha/package.json`, `bhorsha/docker-compose.yml`, `bhorsha/.env.example`, `bhorsha/src/app.setup.ts`, `bhorsha/src/app.module.ts`, `bhorsha/src/config/env.validation.ts`, `bhorsha/src/modules/trips/trips.module.ts`, `bhorsha/src/modules/realtime/realtime.module.ts`, `bhorsha/src/modules/ledger/providers/`, `render.yaml`, `bhorsha/doc/DEPLOY.md`, `.gitignore`
