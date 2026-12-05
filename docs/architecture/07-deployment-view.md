# 7. Deployment view

No Dockerfile and no CI workflow are in this repository. The app is run in two ways: on a laptop, or on Render with Neon as the database.

## Local development

The database and the mail catcher run in Docker. The API runs on the host with pnpm.

```mermaid
flowchart LR
    dev["Developer machine"]
    subgraph compose["docker compose, bhorsha/docker-compose.yml"]
        dbc["db service<br/>PostgreSQL 16 image, pinned tag"]
        mp["mailpit service<br/>SMTP and web UI"]
    end
    api["API on the host<br/>pnpm start:dev, port from PORT"]

    dev --> api
    api -->|"DB_HOST and DB_PORT, default port 5433"| dbc
    api -->|"MAIL_HOST and MAIL_PORT, default port 1025"| mp
```

| Step | Command or file | Notes |
|---|---|---|
| Install | `pnpm install` in `bhorsha/` | Uses `bhorsha/pnpm-lock.yaml` |
| Settings | Copy `bhorsha/.env.example` to `.env` | Set `JWT_ACCESS_SECRET` to your own value |
| Database | `docker compose up -d` in `bhorsha/` | The first start loads tables and demo data from the image. The database port is mapped to the host |
| API | `pnpm start:dev` | Swagger at /api/docs on the chosen port |
| Email | Mailpit web UI on port 8025 | Shows SOS emails |
| Reset | `docker compose down -v` | Deletes the database volume. The next start loads fresh data |

Source: `bhorsha/docker-compose.yml`, `bhorsha/.env.example`, `bhorsha/package.json`.

## Free hosting: Render and Neon

`render.yaml` in the repository root defines one Render web service. Its root directory is `bhorsha`. The database is not on Render. It is a Neon Postgres project in the same region.

```mermaid
flowchart LR
    repo["Git repository branch"]
    render["Render web service<br/>Node 22, free plan, Singapore"]
    neon[("Neon Postgres<br/>SSL required")]
    user["Browser or client"]

    repo -->|"build on push"| render
    user -->|"HTTPS"| render
    render -->|"TLS connection, DB_SSL true"| neon
```

Build and start, from `render.yaml`:

- The build installs with the lock file, then runs the Nest build. pnpm is run through `npx` at a pinned version.
- The start command runs the compiled entry point with Node.
- The health check path is the API root under the prefix.

Environment variables set in `render.yaml`: `NODE_VERSION`, `NODE_ENV` (production), `DB_PORT`, `DB_SSL`, `DB_POOL_MAX`, `DB_LOGGING`, `JWT_ACCESS_TTL`, `BCRYPT_ROUNDS`, `ALLOW_X_USER_ID` (false) and `RIDER_REQUEST_TTL_SECONDS`. Render generates `JWT_ACCESS_SECRET` on the first deploy.

Variables Render asks for, with values taken from the Neon connection: `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`. Their values are not stored in the repository.

Limits on the free plan are listed in `bhorsha/doc/DEPLOY.md`. The service sleeps when idle. SOS does not work on this setup because it has no SMTP server. The demo accounts use a public password, so the hosted database must hold no real data.

## Environment variable names

Names only. Values are in `.env` (not committed), in the Render settings, or in the compose file defaults.

| Variable | Read by | Purpose |
|---|---|---|
| `PORT` | `bhorsha/src/main.ts`, `bhorsha/src/config/env.validation.ts` | HTTP port |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | `bhorsha/src/app.module.ts`, `bhorsha/src/config/env.validation.ts` | Database connection. Host, user and name are required |
| `DB_SSL` | `bhorsha/src/app.module.ts` | `true` for hosted Postgres |
| `DB_POOL_MAX`, `DB_LOGGING` | `bhorsha/src/app.module.ts` | Pool size; SQL logging |
| `JWT_ACCESS_SECRET`, `JWT_ACCESS_TTL` | `bhorsha/src/modules/identity/identity.module.ts`, `bhorsha/src/modules/identity/jwt.strategy.ts` | Token signing secret (required) and lifetime |
| `BCRYPT_ROUNDS` | `bhorsha/src/modules/identity/password.service.ts` | Password hashing cost, default 12 |
| `ALLOW_X_USER_ID` | `bhorsha/src/common/guards/jwt-auth.guard.ts` | Development-only header login. Off in production |
| `NODE_ENV` | `bhorsha/src/common/guards/jwt-auth.guard.ts` | `production` turns the header login off |
| `RIDER_REQUEST_TTL_SECONDS` | `bhorsha/src/modules/sharing/join-requests.service.ts` | Lifetime of a pending join request |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_FROM` | `bhorsha/src/modules/notify/notify.service.ts` | SMTP server and sender. Read directly, not validated at start-up |
| `DB_IMAGE`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | `bhorsha/docker-compose.yml` | Compose only: which image to run and how to create the database |
| `REDIS_HOST`, `REDIS_PORT` | Listed in `bhorsha/.env.example` | Not read by any code |
| `DATABASE_URL` | Listed in `bhorsha/.env.example` | Not read by the API. Used by database tools |

Planned, not read yet: payment provider variables are named in comments in `bhorsha/src/modules/ledger/providers/bkash.provider.ts` and `bhorsha/src/modules/ledger/ledger.module.ts`. The `PAYMENT_PROVIDER` switch is also planned there.
