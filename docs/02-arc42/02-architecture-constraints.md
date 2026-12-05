# 2. Architecture constraints

This section lists the constraints the architecture must respect: the technical ones, the course context, and the coding conventions that the code follows.

## Technical constraints

| Constraint | Background and evidence |
|---|---|
| Node.js 20.19 or later, 22.13 or later, or 24.11 or later (TypeORM 1.x needs one of these). Render runs Node.js 22 | `bhorsha/README.md` (quick start); `render.yaml` (`NODE_VERSION` 22) |
| pnpm for packages; Vitest for tests; oxlint for linting; Prettier for formatting | `bhorsha/package.json`, `bhorsha/.oxlintrc.json`, `bhorsha/.prettierrc` |
| TypeScript 6 with ES modules (`"type": "module"`) | `bhorsha/package.json`, `bhorsha/tsconfig.json` |
| NestJS 12 on the Express platform, with `@nestjs/typeorm` 12 and `@nestjs/jwt` 12 | `bhorsha/package.json` |
| PostgreSQL 16 in Docker. The schema and demo data come from a pinned image, set with `DB_IMAGE` | `bhorsha/docker-compose.yml`, `bhorsha/.env.example`, `bhorsha/doc/databaseSQL.md` |
| TypeORM 1.x with `synchronize` off. The API maps to existing tables and does not create them | `bhorsha/src/app.module.ts`, `bhorsha/package.json` |
| bcrypt for password hashes (cost `BCRYPT_ROUNDS`, default 12) | `bhorsha/package.json`, `bhorsha/src/modules/identity/password.service.ts` |
| No PostGIS. Locations are plain latitude and longitude | root `README.md`, section 4 (in this repository's copy of the design) |
| No Redis, Socket.IO, push, payments or maps in the running code. The Redis variables in `.env.example` are not read | `bhorsha/src/` (no imports found); `bhorsha/.env.example` |
| Hosted demo on free plans: a Render web service and a Neon Postgres database | `render.yaml`, `bhorsha/doc/DEPLOY.md` |
| SMTP for SOS email. Mailpit locally. The built-in client has no TLS and no login | `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/docker-compose.yml` |

## Organisational constraints

| Constraint | Background and evidence |
|---|---|
| Course deliverable with a due date (19 November 2026) and a backend-only scope | Root `README.md`, section 26 |
| One role per team member. Each person builds and tests the endpoints of their own role | Root `README.md`, sections 1 and 26 |
| Scope is limited to what the report needs. Future work starts after that | Root `README.md`, section 26 ("Future work") |
| The code is one app in `bhorsha/`, not a Turborepo monorepo. The root README describes a wider layout | Root `README.md`, section 4 |

## Conventions the code follows

- All routes sit under the global prefix `api/v1` (`bhorsha/src/app.setup.ts`).
- Every request body is a class-validator DTO. The global `ValidationPipe` uses `whitelist` and `forbidNonWhitelisted` (`bhorsha/src/app.setup.ts`).
- Every error leaves through one global exception filter (`bhorsha/src/common/filters/all-exceptions.filter.ts`). See [ADR-0007](../04-adr/0007-one-response-envelope-and-error-shape.md).
- A module writes only its own tables. Another module reaches them through an exported service (`bhorsha/src/modules/trips/trips.module.ts`, `bhorsha/src/modules/sharing/sharing.module.ts`).
- Route order matters. `DriverRidesController` is registered before `RidesController`, so that `GET /rides/open` is not caught by `GET /rides/:id` (`bhorsha/src/modules/trips/trips.module.ts`).
- Environment variables are checked at start-up for the core settings (`bhorsha/src/config/env.validation.ts`).
- The committed `bhorsha/.env.example` holds local values and placeholders only. Real values stay in a git-ignored `.env`, the hosting dashboard or the Render settings. The root `.gitignore` ignores `.env`.

## Legal and regulatory drivers

The root `README.md` (section 3) lists the rules that shape the design: the ride-sharing guidelines, the taxi fare limits, and the payments law. The code applies one of them directly: each fare is capped at the legal ceiling stored in the `fare_rules` table (`bhorsha/src/modules/pricing/pricing.service.ts`). The other rules are not implemented in this repository. The figures and sources in the root README are not re-checked here.

**Evidence:** `bhorsha/package.json`, `bhorsha/docker-compose.yml`, `bhorsha/.env.example`, `bhorsha/src/app.setup.ts`, `bhorsha/src/app.module.ts`, `bhorsha/src/config/env.validation.ts`, `bhorsha/src/modules/trips/trips.module.ts`, `render.yaml`, `bhorsha/doc/DEPLOY.md`, `.gitignore`
