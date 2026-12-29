# 7. Deployment view

This section describes where the backend runs: on a developer machine, and on the free hosted demo (Render for the API, Neon for PostgreSQL). The diagrams are in [C4 Deployment](../03-c4-model/05-deployment.md).

The API is run in three ways: with pnpm on a laptop, in a container together with the web app and the database, or on Render with Neon as the database. CI tests each push, and Render deploys `main` when every check has passed. The driver app is a static web page. `pnpm build` in `driver-app/` writes its files into a folder `out`, and any static web host can serve them. The repository has no deployment file for it. This page describes the files in the repository, not which version is live.

## Local development

The database and the mail catcher run in Docker. The API runs on the host with pnpm.

| Step | Command or file | Notes |
|---|---|---|
| Install | `pnpm install` in `bhorsha/` | Uses `bhorsha/pnpm-lock.yaml` |
| Settings | Copy `bhorsha/.env.example` to `.env` | Set `JWT_ACCESS_SECRET` to your own value |
| Database | `docker compose up -d` in `bhorsha/` | The first start loads the base tables and demo data from the image. The database port is mapped to the host |
| Newer tables | `pnpm migration:run` in `bhorsha/` | Runs the open migrations. Needed after the first start, after a reset and after each pull with a new migration. The API does not work without it |
| API | `pnpm start:dev` in `bhorsha/` | Swagger at `/api/docs` on the chosen port |
| Email and SMS | Mailpit web UI on port 8025 | Shows all emails, and a copy of each SMS text |
| Driver app | `pnpm dev` in `driver-app/` | Port 3003. By default `CORS_ORIGINS` allows this port and port 3001, where the web app runs |
| Reset | `docker compose down -v` in `bhorsha/` | Deletes the database volume. The next start loads fresh data. Then run the migrations again |

Source: `bhorsha/docker-compose.yml`, `bhorsha/.env.example`, `bhorsha/package.json`, `bhorsha/README.md`.

## Everything in containers

`docker compose --profile app up -d --build` in `bhorsha/` starts the web app, the API, the database and Mailpit. Without the profile, only the database and Mailpit start.

| Container | Image | Notes |
|---|---|---|
| `bhorsha-api` | Built from `bhorsha/Dockerfile`, in stages: the last one holds only the compiled code and the packages it needs, and runs without root rights | Runs the open migrations, then the API. Its health check asks for the API root |
| `bhorsha-web` | Built with the Dockerfile of the web app, from the `main` branch of the repository Bhorsha_Frontend or from the folder in `WEB_SOURCE` | Its server calls the API as `http://api:3000`. The browser opens the live connection on `API_PORT` |
| `bhorsha-db`, `bhorsha-mailpit` | The same as for development | |

- The API and the web app answer only on this computer (`127.0.0.1`).
- The API runs in development mode, because production mode refuses addresses with http.
- No `.env` is in an image. The values come from `bhorsha/.env` when the containers start, or from the defaults in the compose file.

## Continuous integration and deployment

`.github/workflows/ci.yml` runs on every push and pull request. It has four jobs:

- **API:** lint, type check, unit tests and build.
- **API end-to-end:** starts the database image and Mailpit, runs the migrations, then the end-to-end tests.
- **Driver app:** type check, lint, tests and build.
- **API image:** after the other three. It builds the image, starts it with the database, and waits for its health check. On `main` it then publishes this image to the registry of GitHub, `ghcr.io/alphaman-0/bhorsha-api`.

Render waits for all checks of a commit on `main`, and then builds and deploys it (`autoDeployTrigger: checksPass` in `render.yaml`). A failed check keeps the version before online. CI does not measure test coverage and does not check these docs.

## Free hosting: Render and Neon

`render.yaml` in the repository root defines one Render web service. Its root directory is `bhorsha`, its plan is free, and its region is Singapore. The database is not on Render. It is a Neon Postgres project in the same region.

- The build installs with the lock file, then runs the Nest build. pnpm is run through `npx` at a pinned version (`render.yaml`).
- The start command first runs the open migrations and then the compiled entry point with Node. If a migration fails, the new version does not start.
- The health check path is the API root under the prefix.
- Render generates `JWT_ACCESS_SECRET` on the first deploy.
- The Neon connection values (`DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`) are entered in the Render settings. `RESEND_API_KEY` with `MAIL_FROM`, `WEB_GATEWAY_SECRET` and `REDIS_URL` are optional and entered there too. Their values are not stored in the repository.
- The web app, the driver app and the support app run on Vercel. `render.yaml` holds their public addresses (`CORS_ORIGINS`, `PAYMENT_RETURN_URL`, `DRIVER_PAYMENT_RETURN_URL`). The browser calls the API from the driver app; the web app and the support app have their own server, which calls the API for them, and only their live connection comes from the browser.
- The service belongs to the Render Blueprint `bhorsha` since 29 December 2026. A change of `render.yaml` is planned and approved (`bhorsha/doc/DEPLOY.md`, "Change a setting").
- The demo uses the fake payment provider and the console SMS provider. No money moves and no SMS is sent.

The limits of the free plan are in `bhorsha/doc/DEPLOY.md`. The service sleeps when idle, and then no timed job runs ([R24](11-risks-and-technical-debt.md)). The plan blocks the SMTP ports, so emails need Resend. There is no Resend key yet: no email leaves the hosted API, and an SOS answers 503 although the ops console shows it. The demo accounts use a public password, so the hosted database must hold no real data. See [risk R1](11-risks-and-technical-debt.md).

## Environments

| Environment | Where it runs | How it is reached |
|---|---|---|
| Local development | Developer machine: API on the host, database and Mailpit in Docker | `http://localhost:<PORT>/api/docs` |
| Local, in containers | Developer machine: web app, API, database and Mailpit in Docker | `http://localhost:<WEB_PORT>`, and `http://localhost:<API_PORT>/api/docs` |
| CI | GitHub Actions: the API with the database image and Mailpit as services | Not reachable from outside |
| Hosted demo | Render web service, with a Neon Postgres database | The Render service URL under the `api/v1` prefix |

No preview or production environment is defined in the repository.

## Environment variables

Names only. Values are in `.env` (not committed), in the Render settings, or in the compose file. The start-up check is in `bhorsha/src/config/env.validation.ts`. The defaults and the allowed values are in `bhorsha/README.md`.

| Environment variable | Read by | Purpose | Required |
|---|---|---|---|
| `PORT` | `bhorsha/src/main.ts` | HTTP port (default 3000) | No |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_NAME` | `bhorsha/src/app.module.ts`, `bhorsha/src/database/data-source.ts` | Database connection of the API and of the migrations | Yes |
| `DB_PASSWORD` | `bhorsha/src/app.module.ts` | Database password | Not in the start-up check |
| `DB_SSL` | `bhorsha/src/app.module.ts` | `true` for hosted Postgres | For hosted Postgres |
| `DB_POOL_MAX`, `DB_CONNECTION_TIMEOUT_MS`, `DB_LOGGING` | `bhorsha/src/app.module.ts` | Pool size (default 10), longest wait for a connection (default 10 seconds), SQL logging | No |
| `NODE_ENV` | `bhorsha/src/config/env.validation.ts`, `bhorsha/src/common/guards/jwt-auth.guard.ts` | `production` turns the header login off and makes more settings required | No |
| `JWT_ACCESS_SECRET` | `bhorsha/src/modules/identity/identity.module.ts` | Token signing secret. At least 32 characters in production | Yes: the app does not start without it |
| `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL_DAYS` | `bhorsha/src/modules/identity/sessions.service.ts` | Lifetime of the access token (default `15m`) and of the refresh token (default 30 days) | No |
| `BCRYPT_ROUNDS` | `bhorsha/src/modules/identity/password.service.ts` | Password hashing cost (default 12) | No |
| `ALLOW_X_USER_ID` | `bhorsha/src/common/guards/jwt-auth.guard.ts` | Development-only header login. Off in production | No |
| `LOGIN_FAILURES_PER_PHONE`, `LOGIN_FAILURES_PER_IP`, `OTP_SENDS_PER_PHONE_HOUR`, `OTP_SENDS_PER_IP_HOUR` | `bhorsha/src/modules/identity/login-limits.service.ts`, `bhorsha/src/modules/identity/otp.service.ts` | Limits on logins and one-time codes | No |
| `TRUST_PROXY` | `bhorsha/src/main.ts` | How many proxies stand in front of the API, so that limits and logs see the address of the client | In production |
| `WEB_GATEWAY_SECRET` | `bhorsha/src/app.setup.ts` | Shared with the web app's server, which may then name the address of its visitor | No |
| `CORS_ORIGINS` | `bhorsha/src/main.ts` | Origins that may call the API from a browser (default: the web app and the driver app on a laptop) | In production |
| `PUBLIC_API_URL` | `bhorsha/src/modules/ledger/ledger.module.ts`, `bhorsha/src/modules/safety/safety.service.ts` | Public address of the API, for the fake checkout page and the SOS tracking link. https in production | In production |
| `PAYMENT_PROVIDER`, `ALLOW_FAKE_PAYMENTS` | `bhorsha/src/modules/ledger/ledger.module.ts` | `fake` or `bkash`. Production refuses `fake` unless it is allowed | In production |
| `PAYMENT_RETURN_URL` | `bhorsha/src/modules/ledger/payments.service.ts` | Page of the web app that the payer comes back to. https in production | In production |
| `DRIVER_PAYMENT_RETURN_URL` | `bhorsha/src/modules/ledger/payments.service.ts` | The same page of the driver app, for dues that are paid there. Without it, drivers also go to the web app | No |
| `BKASH_BASE_URL`, `BKASH_APP_KEY`, `BKASH_APP_SECRET`, `BKASH_USERNAME`, `BKASH_PASSWORD` | `bhorsha/src/modules/ledger/ledger.module.ts` | Merchant account at bKash | With `PAYMENT_PROVIDER=bkash` |
| `PAYMENT_EXPIRE_MINUTES`, `REFUND_STUCK_AFTER_HOURS`, `RECONCILE_CATCHUP_DAYS` | `bhorsha/src/modules/ledger/` | Times for payments, refunds and the nightly check | No |
| `COMMISSION_BPS`, `DRIVER_DUES_LIMIT_TK`, `CHANGE_AS_CREDIT`, `MAX_CHANGE_TK` | `bhorsha/src/modules/ledger/ledger.service.ts` | Commission, dues limit and ride credit | No |
| `SMS_PROVIDER`, `ALLOW_CONSOLE_SMS` | `bhorsha/src/modules/notify/sms.provider.ts` | `console` is the only provider. Production refuses it unless it is allowed | In production |
| `MAIL_PROVIDER`, `MAIL_FROM`, `RESEND_API_KEY` | `bhorsha/src/modules/notify/notify.service.ts` | `smtp` (default) or `resend`, the sender, and the key for Resend | The last two with `resend` |
| `MAIL_HOST`, `MAIL_PORT` | `bhorsha/src/modules/notify/notify.service.ts` | SMTP server (default: the local Mailpit). Not checked at start-up | No |
| `REDIS_URL` | `bhorsha/src/modules/realtime/realtime.module.ts`, `bhorsha/src/main.ts` | Redis for live positions, socket tickets and socket events. Empty: they stay in memory | With more than one API process |
| `DISPATCH_ENABLED` and the other `DISPATCH_*` | `bhorsha/src/modules/dispatch/dispatch-settings.ts` | Offers to drivers: on or off, times, sizes and radius | No |
| `SHARED_MATCHING_ENABLED`, `HANDOVER_TIMEOUT_ENABLED`, `WOMEN_ONLY_SHARING_ENABLED` | `bhorsha/src/modules/sharing/shared-matching.service.ts`, `bhorsha/src/modules/trips/` | Switches for three features. Only women-only sharing is off by default | No |
| `TRAVEL_SPEED_KMH_*`, `TRAFFIC_PEAK_HOURS`, `TRAFFIC_PEAK_FACTOR`, `SURGE_ENABLED`, `SURGE_STEP` | `bhorsha/src/modules/pricing/` | Predicted travel time, and surge (off by default) | No |
| `CANCEL_FREE_WINDOW_SECONDS`, `CANCEL_ETA_GROWTH_SECONDS`, `CANCELLATION_FEE_TK`, `PICKUP_ETA_SPEED_KMH` | `bhorsha/src/modules/trips/cancellation-policy.ts` | When a cancel is free, and the fee | No |
| `FLOOD_CORRIDOR_METERS`, `DEEP_WATER_DEFAULT_HOURS` | `bhorsha/src/modules/flood/` | Width of the checked route, and the default length of a deep-water rule | No |
| `RIDER_REQUEST_TTL_SECONDS` | `bhorsha/src/modules/sharing/join-requests.service.ts` | Lifetime of a pending join request (default 12) | No |
| `DRIVER_OFFLINE_AFTER_SECONDS`, `REALTIME_STALE_SECONDS` | `bhorsha/src/modules/fleet/driver-heartbeat.service.ts`, `bhorsha/src/modules/realtime/location.service.ts` | When a silent driver goes offline, and when a position is too old | No |
| `REQUEST_LOG_RETENTION_DAYS`, `BREADCRUMB_RETENTION_DAYS` | `bhorsha/src/modules/audit/request-logs.service.ts`, `bhorsha/src/modules/realtime/breadcrumb-retention.service.ts` | How long request logs and trip positions are kept (default 90 days) | No |
| `NEXT_PUBLIC_API_URL` | `driver-app/src/lib/client.ts` | Address of the API for the driver app. It is built into the pages, so everybody can read it (default: the local API) | For a hosted driver app |
| `DB_IMAGE`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | `bhorsha/docker-compose.yml` | Compose only: which database image to run and how to create the database | Compose only |
| `API_PORT`, `WEB_PORT`, `WEB_SOURCE` | `bhorsha/docker-compose.yml` | Compose with the profile `app`: the ports on the computer, and where the web app comes from | Compose only |
| `REDIS_HOST`, `REDIS_PORT` | Listed in `bhorsha/.env.example` | Not read by any code | Not used |
| `DATABASE_URL` | Listed in `bhorsha/.env.example` | Not read by the API. Used by database tools | Not used |

**Evidence:** `bhorsha/Dockerfile`, `bhorsha/.dockerignore`, `bhorsha/docker-compose.yml`, `bhorsha/.env.example`, `render.yaml`, `.github/workflows/ci.yml`, `bhorsha/doc/DEPLOY.md`, `bhorsha/src/config/env.validation.ts`, `bhorsha/src/app.module.ts`, `bhorsha/src/modules/identity/identity.module.ts`, `bhorsha/src/modules/notify/notify.service.ts`
