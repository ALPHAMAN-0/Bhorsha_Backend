# Free hosting: Render + Neon

This puts the Bhorsha API on the internet for free. Use it for demos and testing, not for real riders.

| Part | Runs on | Free plan |
|---|---|---|
| Database (PostgreSQL) | [Neon](https://neon.com) | 1 GB, never expires. Sleeps after 5 minutes idle and wakes in about a second |
| API (this NestJS app) | [Render](https://render.com) free web service | Sleeps after 15 minutes without requests. The next request waits about 1 minute while it wakes |

Don't use Render's own free Postgres: Render deletes it 30 days after you create it.

What the repo already has for this:

- `render.yaml` (repo root): the Render settings, so you don't type them by hand.
- `scripts/load-hosted-db.sh`: loads the tables and demo data into Neon.
- `DB_SSL=true`: makes the API connect over SSL, which Neon requires.

## 1. Create the database on Neon

1. Sign up at [neon.com](https://neon.com) and create a project:
   - **Postgres version:** 16, the same as the Docker image.
   - **Region:** AWS Asia Pacific (Singapore), the closest one to Dhaka and the same region as Render.
2. Open **Connect**, turn **Connection pooling off**, and copy the connection string. It looks like this:

   ```text
   postgresql://neondb_owner:PASSWORD@ep-xxxx-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require
   ```

   Keep it private. It contains the database password.

## 2. Load the tables and demo data

The schema and the demo data live inside the Docker image `siam001/bhorsha-db:2.0.0`, so the script runs `psql` from that image. You need Docker running, but no local `psql`.

Run this from the `bhorsha/` folder:

```bash
DATABASE_URL='postgresql://neondb_owner:PASSWORD@ep-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require' ./scripts/load-hosted-db.sh
```

The last line should say `ALL CHECKS PASSED`.

- **Running it again does nothing.** If the tables are already there, the script stops without changing anything.
- **Fresh demo data:** the demo join requests and route offers expire 2 hours after loading, the same as locally. Add `--reset` to delete everything and load a fresh seed. It asks you to type `RESET` first.

**Then the migrations.** The image holds only the base schema, and the API needs what the files in `src/database/migrations/` add (among others: the request log, idempotency keys, the ledger, payments, phone codes and sessions, suspensions, dispatch, flood reports, driver papers, chat and SOS alerts). Without them login fails. Run this from the `bhorsha/` folder, with the same Neon values (the direct host, not `-pooler`):

```bash
DB_HOST=ep-xxxx.ap-southeast-1.aws.neon.tech DB_PORT=5432 DB_USER=neondb_owner DB_PASSWORD='PASSWORD' DB_NAME=neondb DB_SSL=true pnpm migration:run
```

Values in the shell win over your local `.env`, so this goes to Neon, not to Docker. This first run is only needed once by hand. After that Render applies new migrations itself on every deploy (see "Migrations on every deploy" below).

## 3. Create the API on Render

1. Push this repo to GitHub. Render reads `render.yaml` from the branch you pick.
2. Sign up at [render.com](https://render.com) with GitHub. Go to **New → Blueprint** and pick the `Bhorsha_Backend` repo.
3. Render asks for the values marked `sync: false` in `render.yaml`. Take the first four from the Neon connection string:

   | Render asks for | Part of the string | Example |
   |---|---|---|
   | `DB_HOST` | after `@`, up to `/` | `ep-xxxx-xxxx.ap-southeast-1.aws.neon.tech` |
   | `DB_USER` | after `postgresql://`, up to `:` | `neondb_owner` |
   | `DB_PASSWORD` | after `:`, up to `@` | `PASSWORD` |
   | `DB_NAME` | after the last `/`, up to `?` | `neondb` |

   In production the API refuses to start without these four:

   | Render asks for | Value |
   |---|---|
   | `RESEND_API_KEY`, `MAIL_FROM` | From [Email (Resend)](#email-resend) below |
   | `PAYMENT_RETURN_URL` | The page the payer comes back to: `https://<web app>/payments/return` |
   | `CORS_ORIGINS` | The addresses of the web app and the driver app, separated by a comma |

   The API also runs without these three:

   | Render asks for | Value |
   |---|---|
   | `DRIVER_PAYMENT_RETURN_URL` | `https://<driver app>/payments/return`, for dues that a driver pays. Without it, drivers come back to the web app's page |
   | `WEB_GATEWAY_SECRET` | The same value as in the settings of the web app's server (`openssl rand -hex 32`). With it, the limits per network count each visitor of the web app, not its server |
   | `REDIS_URL` | The `rediss://` address of a Redis. Without it, live locations stay in the API's memory, which is right for one instance |

   `render.yaml` sets everything else, and Render generates `JWT_ACCESS_SECRET` itself.

   Render asks only when it creates the Blueprint. In a service that already exists it [ignores new `sync: false` values](https://render.com/docs/blueprint-spec), so add the missing ones by hand under **Environment** before the next deploy.
4. Click **Apply**. The first build takes a few minutes.

When it's live, the URLs are (the name may differ if `bhorsha-api` is taken):

- Health check: `https://bhorsha-api.onrender.com/api/v1` returns `"Hello World!"`
- Swagger: `https://bhorsha-api.onrender.com/api/docs`

If the name differs, set `PUBLIC_API_URL` to your address (`https://…`, without `/api/v1`). `render.yaml` sets it to `https://bhorsha-api.onrender.com`. The checkout page of the fake payment provider and the tracking link of an SOS are built from it.

Log in with `POST /auth/login` as the seed admin: phone `+8801700000001`, password `Bhorsha@123`.

From then on, every push to that branch deploys again on its own.

### Without the Blueprint

If you'd rather create the service by hand (**New → Web Service**), use the same values as `render.yaml`:

- **Root Directory:** `bhorsha`
- **Build Command:** `npx --yes pnpm@12.16.1 install --frozen-lockfile --prod=false && npx --yes pnpm@12.16.1 run build`
- **Start Command:** `npx --yes pnpm@12.16.1 run migration:run:prod && node dist/main`
- **Health Check Path:** `/api/v1`
- **Environment:** every variable listed under `envVars` in `render.yaml`. For `JWT_ACCESS_SECRET`, use a long random value, such as the output of `openssl rand -base64 32`.

Don't set `PORT`. Render sets it, and `main.ts` reads it.

## Migrations on every deploy

`render.yaml` starts the API with `pnpm run migration:run:prod && node dist/main`. `migration:run:prod` runs the TypeORM CLI on the already-built `dist/database/data-source.js` (no second build), so every deploy applies the migrations a pull added before the new code takes traffic. It needs no paid pre-deploy command. Migrations that are already applied are skipped, so a restart is harmless; if one fails, the start fails and Render keeps the previous version running. For a hand-made service, use the same Start Command: `npx --yes pnpm@12.16.1 run migration:run:prod && node dist/main`.

## Which branch, and CI

Render should deploy from `main`. Auto-deploy only works when Render is linked to the repo through its GitHub App: a service made from the public repo URL never hears about a push and keeps its first build (no webhook shows under the repo's Settings → Webhooks, and no Render check appears on commits). To fix it, in the Render dashboard open the service → Settings → Repository and connect `ALPHAMAN-0/Bhorsha_Backend` through GitHub (give the Render app access to the repo). Until then, deploy by hand: `render deploys create <service-id> --wait`. CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit tests, build and the end-to-end tests against the database image on every pull request and push; it must be green before a pull request is merged into `main`, so Render never deploys a red build.

## Client IP addresses

The request log saves each client's IP address, and the login and phone-code limits count failures per network (README §18). On Render, requests reach the API through Render's proxies, so without help every request seems to come from a proxy's address: the request log shows the proxy, and one attacker's failed logins would lock everyone out together. `TRUST_PROXY` tells Express how many proxies to look through in the `X-Forwarded-For` header, and production refuses to start without it.

Render doesn't document how many proxies there are (one [community report](https://community.render.com/t/what-number-of-proxies-sit-in-front-of-an-express-app-deployed-on-render/35981) found 3), and it adds to `X-Forwarded-For` without clearing what the client sent. A number that is too high lets a client write any address it likes, so find the smallest one that works:

1. `render.yaml` sets `TRUST_PROXY` to `1`. For a service made by hand, add it under **Environment** and let it redeploy.
2. Call any endpoint from your phone or laptop and copy the `X-Request-Id` response header (Swagger shows it).
3. As the admin, call `GET /request-logs?requestId=` with its first 8 characters, and compare `ip_address` with your public IP (search "what is my IP").
4. If it shows another address (a `10.x` one, or a proxy's), raise `TRUST_PROXY` by one and repeat. Stop at the first value that shows your own IP.

Locally, leave it at `0`. [Express behind proxies](https://expressjs.com/en/guide/behind-proxies.html) explains the setting.

## Email (Resend)

The API sends a welcome email after sign-up (only to users who give an email address), trip receipts, suspension notices and SOS alerts. Render's free plan blocks the SMTP ports (25, 465, 587), so on Render the API sends through Resend's HTTP API instead (`MAIL_PROVIDER=resend`). Locally it keeps using Mailpit (`MAIL_PROVIDER=smtp`, the default).

1. Make an account at https://resend.com (free plan: 3,000 emails a month, 100 a day).
2. **Domains → Add Domain**, e.g. `bhorsha.com` (or a subdomain such as `mail.bhorsha.com`), and add the DNS records it shows at your domain's DNS host. Wait until it says Verified. Without a verified domain, Resend only delivers to your own Resend account's address, which is enough for a first test with `onboarding@resend.dev` as `MAIL_FROM`.
3. **API Keys → Create API Key** with "Sending access". Copy it once: it starts with `re_`.
4. In the Render dashboard, **Environment**: `MAIL_PROVIDER` = `resend`, `RESEND_API_KEY` = the key, `MAIL_FROM` = an address on the verified domain, e.g. `no-reply@bhorsha.com` (a bare address: the API adds the sender name).

The API refuses to start with `MAIL_PROVIDER=resend` and no key or `MAIL_FROM`, so a missing value shows in the deploy log instead of silently dropping emails. A failed email never fails the sign-up: it is logged as `The welcome email for user #N was not delivered`. Resend's dashboard (**Emails**) shows every email it accepted and whether it was delivered.

## Things to know

- **The first request after a break is slow.** Open the Swagger URL a minute before a demo. Render's rules don't allow pinging the free service to keep it awake.
- **An SOS sends no real SMS.** `POST /sos` and `POST /rides/:id/sos` save the alert, show it in the ops consoles that are open, and email the safety inbox through Resend. The address of the inbox is fixed (`SAFETY_INBOX` in `src/modules/safety/safety.service.ts`), so it needs a real mailbox, and Resend needs a verified domain to send to it. The text to the emergency contact goes only to the log, because `console` is the only SMS provider, but the API counts it as sent. So both endpoints answer `503 SERVICE_UNAVAILABLE` only when the email fails and there is no emergency contact to text. The text holds a live-tracking link, built from `PUBLIC_API_URL`.
- **The demo passwords are public.** Every seed account uses `Bhorsha@123`, including the admin, and the README says so. Anyone who finds the URL can log in as admin. Don't put real data in this database.
- **Swagger is public too**, the same as locally.
- **The request log grows with every request.** If Neon's free storage fills up, lower `REQUEST_LOG_RETENTION_DAYS` (for example to `30`) in the Render dashboard. `SELECT pg_size_pretty(pg_total_relation_size('request_logs'));` shows its size.
- **CORS allows only `CORS_ORIGINS`.** Browser apps may call the API only from the origins listed there, comma-separated (in development the default is the web app on `http://localhost:3001` and the driver app on `http://localhost:3003`; in production it must be set, or the API refuses to start). Add each hosted frontend's URL in the Render dashboard. The Capacitor build of the driver app calls from `capacitor://localhost` (iOS) and `http://localhost` (Android), so add those too when you ship it.
- **Local development doesn't change.** `.env` keeps `DB_SSL=false` (or leaves it out), and `docker compose` works as before.
