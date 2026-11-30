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

## 3. Create the API on Render

1. Push this repo to GitHub. Render reads `render.yaml` from the branch you pick.
2. Sign up at [render.com](https://render.com) with GitHub. Go to **New → Blueprint** and pick the `Bhorsha_Backend` repo.
3. Render asks for four values. Take each one from the Neon connection string:

   | Render asks for | Part of the string | Example |
   |---|---|---|
   | `DB_HOST` | after `@`, up to `/` | `ep-xxxx-xxxx.ap-southeast-1.aws.neon.tech` |
   | `DB_USER` | after `postgresql://`, up to `:` | `neondb_owner` |
   | `DB_PASSWORD` | after `:`, up to `@` | `PASSWORD` |
   | `DB_NAME` | after the last `/`, up to `?` | `neondb` |

   `render.yaml` sets everything else. Render generates `JWT_ACCESS_SECRET` itself, so there is no secret to make up.
4. Click **Apply**. The first build takes a few minutes.

When it's live, the URLs are (the name may differ if `bhorsha-api` is taken):

- Health check: `https://bhorsha-api.onrender.com/api/v1` returns `"Hello World!"`
- Swagger: `https://bhorsha-api.onrender.com/api/docs`

Log in with `POST /auth/login` as the seed admin: phone `+8801700000001`, password `Bhorsha@123`.

From then on, every push to that branch deploys again on its own.

### Without the Blueprint

If you'd rather create the service by hand (**New → Web Service**), use the same values as `render.yaml`:

- **Root Directory:** `bhorsha`
- **Build Command:** `npx --yes pnpm@12.16.1 install --frozen-lockfile --prod=false && npx --yes pnpm@12.16.1 run build`
- **Start Command:** `node dist/main`
- **Health Check Path:** `/api/v1`
- **Environment:** every variable listed under `envVars` in `render.yaml`. For `JWT_ACCESS_SECRET`, use a long random value, such as the output of `openssl rand -base64 32`.

Don't set `PORT`. Render sets it, and `main.ts` reads it.

## Things to know

- **The first request after a break is slow.** Open the Swagger URL a minute before a demo. Render's rules don't allow pinging the free service to keep it awake.
- **SOS doesn't work on the free setup.** `POST /sos` and `POST /rides/:id/sos` email through an SMTP server, which is Mailpit locally. Render has no Mailpit, so both endpoints answer `503 SERVICE_UNAVAILABLE`. Fixing this needs a hosted mail service, and `notify.service.ts` would have to learn SMTP login and TLS first.
- **The demo passwords are public.** Every seed account uses `Bhorsha@123`, including the admin, and the README says so. Anyone who finds the URL can log in as admin. Don't put real data in this database.
- **Swagger is public too**, the same as locally.
- **CORS is off.** A frontend that calls the API from the browser needs either its own server-side gateway (the plan for the Next.js app) or `app.enableCors(...)` in `main.ts`.
- **Local development doesn't change.** `.env` keeps `DB_SSL=false` (or leaves it out), and `docker compose` works as before.
