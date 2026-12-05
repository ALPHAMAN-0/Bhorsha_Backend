# 7. Deployment view

This section describes where the backend runs: on a developer machine with Docker, and on the free hosted demo (Render for the API, Neon for PostgreSQL). The diagrams are in [C4 Deployment](../03-c4-model/05-deployment.md).

No Dockerfile and no CI workflow are in this repository. The API is run in two ways: on a laptop, or on Render with Neon as the database.

## Local development

The database and the mail catcher run in Docker. The API runs on the host with pnpm.

| Step | Command or file | Notes |
|---|---|---|
| Install | `pnpm install` in `bhorsha/` | Uses `bhorsha/pnpm-lock.yaml` |
| Settings | Copy `bhorsha/.env.example` to `.env` | Set `JWT_ACCESS_SECRET` to your own value |
| Database | `docker compose up -d` in `bhorsha/` | The first start loads the tables and demo data from the image. The database port is mapped to the host |
| API | `pnpm start:dev` in `bhorsha/` | Swagger at `/api/docs` on the chosen port |
| Email | Mailpit web UI on port 8025 | Shows SOS emails |
| Reset | `docker compose down -v` in `bhorsha/` | Deletes the database volume. The next start loads fresh data |

Source: `bhorsha/docker-compose.yml`, `bhorsha/.env.example`, `bhorsha/package.json`, `bhorsha/README.md`.

## Free hosting: Render and Neon

`render.yaml` in the repository root defines one Render web service. Its root directory is `bhorsha`, its plan is free, and its region is Singapore. The database is not on Render. It is a Neon Postgres project in the same region.

- The build installs with the lock file, then runs the Nest build. pnpm is run through `npx` at a pinned version (`render.yaml`).
- The start command runs the compiled entry point with Node.
- The health check path is the API root under the prefix.
- Render generates `JWT_ACCESS_SECRET` on the first deploy.
- The Neon connection values (`DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`) are entered in the Render settings. Their values are not stored in the repository.

The limits of the free plan are in `bhorsha/doc/DEPLOY.md`. The service sleeps when idle. SOS does not work on this setup because it has no SMTP server. The demo accounts use a public password, so the hosted database must hold no real data. See [risk R1](11-risks-and-technical-debt.md).

## Environments

| Environment | Where it runs | How it is reached |
|---|---|---|
| Local development | Developer machine: API on the host, database and Mailpit in Docker | `http://localhost:<PORT>/api/docs` |
| Hosted demo | Render web service, with a Neon Postgres database | The Render service URL under the `api/v1` prefix |

No preview or production environment is defined in the repository.

## Environment variables

Names only. Values are in `.env` (not committed), in the Render settings, or in the compose file. The start-up check is in `bhorsha/src/config/env.validation.ts`.

| Environment variable | Read by | Purpose | Required |
|---|---|---|---|
| `PORT` | `bhorsha/src/main.ts`, `bhorsha/src/config/env.validation.ts` | HTTP port | Checked at start-up |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_NAME` | `bhorsha/src/app.module.ts`, `bhorsha/src/config/env.validation.ts` | Database connection | Checked at start-up |
| `DB_SSL` | `bhorsha/src/app.module.ts`, `bhorsha/src/config/env.validation.ts` | `true` for hosted Postgres | Checked at start-up |
| `DB_PASSWORD` | `bhorsha/src/app.module.ts` | Database password | Not in the start-up check |
| `DB_POOL_MAX` | `bhorsha/src/app.module.ts` | Connection pool size (default 10) | No |
| `DB_LOGGING` | `bhorsha/src/app.module.ts` | SQL logging | No |
| `JWT_ACCESS_SECRET` | `bhorsha/src/modules/identity/identity.module.ts` | Token signing secret. Read with `getOrThrow` | Yes: the app does not start without it |
| `JWT_ACCESS_TTL` | `bhorsha/src/modules/identity/identity.module.ts`, `bhorsha/src/modules/identity/auth.service.ts` | Token lifetime (default `15m`) | No |
| `BCRYPT_ROUNDS` | `bhorsha/src/modules/identity/password.service.ts` | Password hashing cost (default 12) | No |
| `ALLOW_X_USER_ID` | `bhorsha/src/common/guards/jwt-auth.guard.ts` | Development-only header login. Off in production | No |
| `NODE_ENV` | `bhorsha/src/common/guards/jwt-auth.guard.ts` | `production` turns the header login off | No |
| `RIDER_REQUEST_TTL_SECONDS` | `bhorsha/src/modules/sharing/join-requests.service.ts` | Lifetime of a pending join request (default 12) | No |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_FROM` | `bhorsha/src/modules/notify/notify.service.ts` | SMTP server and sender. Read directly, not checked at start-up | No |
| `DB_IMAGE`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | `bhorsha/docker-compose.yml` | Compose only: which database image to run and how to create the database | Compose only |
| `REDIS_HOST`, `REDIS_PORT` | Listed in `bhorsha/.env.example` | Not read by any code | Not used |
| `DATABASE_URL` | Listed in `bhorsha/.env.example` | Not read by the API. Used by database tools | Not used |

Planned, not read yet: the payment provider variables are named in comments in `bhorsha/src/modules/ledger/providers/bkash.provider.ts` and `bhorsha/src/modules/ledger/ledger.module.ts`. The `PAYMENT_PROVIDER` switch is also planned there.

**Evidence:** `bhorsha/docker-compose.yml`, `bhorsha/.env.example`, `render.yaml`, `bhorsha/doc/DEPLOY.md`, `bhorsha/src/config/env.validation.ts`, `bhorsha/src/app.module.ts`, `bhorsha/src/modules/identity/identity.module.ts`, `bhorsha/src/modules/notify/notify.service.ts`
