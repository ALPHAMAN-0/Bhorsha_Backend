# 2. Architecture constraints

## Technical constraints

| Constraint | Source |
|---|---|
| Node.js 20.19 or later, 22.13 or later, or 24.11 or later (TypeORM 1.x needs one of these) | `bhorsha/README.md` (quick start) |
| pnpm for packages; Vitest for tests; oxlint for linting | `bhorsha/package.json`, `bhorsha/.oxlintrc.json` |
| TypeScript with ES modules (`"type": "module"`), NodeNext resolution | `bhorsha/package.json`, `bhorsha/tsconfig.json` |
| NestJS 12 on the Express platform | `bhorsha/package.json` |
| PostgreSQL 16 in Docker; the schema and demo data come from a pinned Docker Hub image | `bhorsha/docker-compose.yml`, `bhorsha/doc/databaseSQL.md` |
| TypeORM with `synchronize` off. The API maps to existing tables and does not create them | `bhorsha/src/app.module.ts` |
| No PostGIS. Locations are plain latitude and longitude | root README section 4 (in this repo) |
| No Redis, Socket.IO, push, payments or maps in the running code | `bhorsha/src/` (no imports found); root README section 4 |
| Hosted demo on free plans: Render web service and Neon Postgres | `render.yaml`, `bhorsha/doc/DEPLOY.md` |
| SMTP for SOS email. Mailpit locally. No TLS and no login in the built-in client | `bhorsha/src/modules/notify/notify.service.ts` |

## Organisational constraints

| Constraint | Source |
|---|---|
| Course deliverable with a fixed due date (19 November 2026) and a backend-only scope | root README section 26 |
| One role per team member. Each person builds and tests their own role's endpoints | root README sections 1 and 26 |
| Scope is limited to what the report needs. Future work starts only after that | root README section 26 ("Future work") |
| The code is one app in `bhorsha/`, not a Turborepo monorepo | root README section 4 (in this repo) |

## Conventions the code follows

- All routes sit under the global prefix api/v1 (`bhorsha/src/app.setup.ts`).
- Every request body is a class-validator DTO. The global `ValidationPipe` uses `whitelist` and `forbidNonWhitelisted`.
- Every error leaves through one global exception filter (`bhorsha/src/common/filters/all-exceptions.filter.ts`).
- A module writes only its own tables. Another module reaches them through an exported service (`bhorsha/src/modules/trips/trips.module.ts`, `bhorsha/src/modules/sharing/sharing.module.ts`).
- Route order matters. `DriverRidesController` is registered before `RidesController` so that GET /rides/open is not caught by GET /rides/:id (`bhorsha/src/modules/trips/trips.module.ts`).
- Environment variables are checked at start-up (`bhorsha/src/config/env.validation.ts`).
- The committed `.env.example` holds only local values and placeholders. Real values stay in a git-ignored `.env`, the hosting dashboard or the Render settings.

## Legal and regulatory drivers

The root README (section 3) lists the rules that shape the design: the ride-sharing guidelines, the taxi fare limits, and the payments law. The code applies one of them directly. Each fare is capped at the legal ceiling stored in the `fare_rules` table (`bhorsha/src/modules/pricing/pricing.service.ts`). The other rules are not implemented in this repository. The README's own sources and figures are not re-checked here.
