# Bhorsha API

The NestJS backend of Bhorsha, the fair ride-hailing and ride-sharing platform for Dhaka. This folder is the CSC4161 course release of Architecture v3.1: a backend-only API, shown through Swagger UI and Postman and built around driver-to-rider requests.

The architecture, the 54 planned endpoints and the work split are in the [main README](../README.md), especially [§26 CSC4161 Course Release](../README.md#26-csc4161-course-release). Every table, constraint and trigger of the database is in [doc/databaseSQL.md](doc/databaseSQL.md).

**Contents:** [Quick start](#quick-start) · [Environment variables](#environment-variables) · [Logging in](#logging-in) · [How requests and errors look](#how-requests-and-errors-look) · [Endpoints](#endpoints) · [Project structure](#project-structure) · [Adding an endpoint](#adding-an-endpoint) · [Scripts and tests](#scripts-and-tests) · [Troubleshooting](#troubleshooting) · [Status and known issues](#status-and-known-issues) · [Team workflow](#team-workflow)

## Quick start

You need Node.js 20.19+, 22.13+ or 24.11+ (TypeORM 1.x needs one of these), pnpm, and Docker Desktop. Run everything inside this `bhorsha/` folder.

**1. Install the packages.**

```bash
pnpm install
```

**2. Create your `.env` from the template.** `.env` is git-ignored, so your copy stays on your computer.

```bash
cp .env.example .env
```

On Windows: `copy .env.example .env`

**3. Set your own JWT secret.** The server signs login tokens with it, and it won't start without one. Make a random value:

```bash
openssl rand -base64 32
```

If you don't have `openssl` (Windows):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Put the value in `.env`, replacing `change-me-to-a-long-random-string`:

```text
JWT_ACCESS_SECRET=the-value-you-just-made
```

**4. Start the database.** The first run downloads the image, which already holds the 13 tables and demo data.

```bash
docker compose up -d
```

Wait until `docker compose ps` shows `bhorsha-db` as `(healthy)`. Then run the migrations. The image holds only the base schema; the files in `src/database/migrations/` add everything newer (today: `request_logs`, the idempotency keys, the ledger, payments, phone codes and sessions, and suspensions, plus columns the `users` table needs):

```bash
pnpm migration:run
```

Run it again after every pull that adds a file to `src/database/migrations/`. Do not skip it: the API expects those tables and columns, so on a database that has only the image, login and most other routes fail.

**5. Start the API.**

```bash
pnpm start:dev
```

**6. Open Swagger** at http://localhost:3000/api/docs and log in with a [demo account](#demo-accounts).

| What | Where |
|---|---|
| API | http://localhost:3000/api/v1 |
| Swagger UI | http://localhost:3000/api/docs (raw OpenAPI JSON: `/api/docs-json`) |
| Mailpit (SOS emails) | http://localhost:8025 |
| Database | `localhost:5433`, database `bhorsha`, user `bhorsha`, password `bhorsha123` ([DBeaver guide](doc/Photos/Database%20Connection%20On%20Docker%20and%20DBeaver/Approach.md)) |

To start over with fresh demo data, delete the database volume and start again. This deletes everything in your local database:

```bash
docker compose down -v
```

### Everything with Docker

To see the whole system without Node or pnpm, start the web app, the API and the database together:

```bash
docker compose --profile app up -d --build
```

The first time takes a few minutes. After that, the web app is on http://localhost:3001 (the demo accounts are on its login page), and the API, Swagger and Mailpit are at the addresses above. The API applies new migrations by itself. Sign-up codes are in Mailpit.

- The web app comes from the `main` branch of [Bhorsha_Frontend](https://github.com/ALPHAMAN-0/Bhorsha_Frontend). To use your own copy, set `WEB_SOURCE` to its folder.
- If a port is taken, for example because the API already runs with pnpm, set `API_PORT` or `WEB_PORT`, and start with `--build` again.
- `docker compose --profile app down` stops all of it. The data is kept.

`docker compose up -d` without the profile starts only the database and Mailpit, as before.

## Environment variables

`.env.example` lists every variable with a working local value. Only `JWT_ACCESS_SECRET` must be changed.

| Variable | Value in `.env.example` | What it does |
|---|---|---|
| `PORT` | `3000` | Port the API listens on |
| `DB_IMAGE` | `siam001/bhorsha-db:2.0.0` | Database image that `docker compose` runs |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | `bhorsha`, `bhorsha`, `bhorsha123` | Database that `docker compose` creates |
| `API_PORT`, `WEB_PORT`, `WEB_SOURCE` | `3000`, `3001`, empty | Only for `docker compose --profile app`: the ports on your computer, and the folder of your own copy of the web app |
| `DB_HOST`, `DB_PORT` | `localhost`, `5433` | Where the API finds the database. **Required** |
| `DB_USER`, `DB_PASSWORD`, `DB_NAME` | `bhorsha`, `bhorsha123`, `bhorsha` | The API's database login. `DB_USER` and `DB_NAME` are **required** |
| `DB_POOL_MAX`, `DB_LOGGING` | `10`, `false` | Connection pool size; `true` logs every SQL query |
| `DB_CONNECTION_TIMEOUT_MS` | `10000` | How long a request waits for a free pool connection before failing (1000 to 120000) |
| `DB_SSL` | `false` | `true` connects to the database over SSL. Hosted Postgres such as Neon needs it ([free hosting](doc/DEPLOY.md)) |
| `DATABASE_URL` | `postgresql://…@localhost:5433/bhorsha` | The same connection as one URL, for DBeaver or TablePlus. The API doesn't read it |
| `NODE_ENV` | `development` | `production` turns the `x-user-id` fallback off for good |
| `JWT_ACCESS_SECRET` | placeholder | Signs login tokens and keys the phone codes. **Required**; use your own random value (production: at least 32 characters) |
| `JWT_ACCESS_TTL` | `15m` | How long an access token stays valid |
| `JWT_REFRESH_TTL_DAYS` | `30` | How long a refresh token stays valid; each refresh returns a new one |
| `BCRYPT_ROUNDS` | `12` | Password hashing cost (production: at least 12) |
| `LOGIN_FAILURES_PER_PHONE`, `LOGIN_FAILURES_PER_IP` | `5`, `30` | Wrong passwords allowed in 15 minutes per phone and per network before a wait (429) |
| `OTP_SENDS_PER_PHONE_HOUR`, `OTP_SENDS_PER_IP_HOUR` | `5`, `30` | Phone codes allowed in an hour per phone and per network (and one a minute per phone) |
| `SMS_PROVIDER` | `console` | Where texts go. `console` writes them to the API log and to Mailpit; it is the only provider so far |
| `PUBLIC_API_URL` | `http://localhost:3000` | This API's public address: the fake checkout page, and the SOS live-tracking link texted to the emergency contact (R15). Production does not start without it, as https |
| `ALLOW_CONSOLE_SMS` | `false` | Production refuses the console provider unless this is `true`: only for a closed demo, as anyone who can read the log can log in as anyone |
| `ALLOW_X_USER_ID` | `false` | **Dev only.** `true` lets a request without a token use the `x-user-id` header ([details](#the-x-user-id-header-dev-only)) |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_FROM` | `localhost`, `1025`, `emergency@bhorsha.com` | SMTP server for SOS emails (Mailpit locally) |
| `REQUEST_LOG_RETENTION_DAYS` | `90` | Days to keep each row of the [request log](#the-request-log); older rows are deleted every 6 hours. `0` keeps them all |
| `TRUST_PROXY` | `0` | How many proxies sit in front of the API, so the request log and the per-network limits get the client's real IP. `0` locally; **required in production**; for Render see [DEPLOY.md](doc/DEPLOY.md#client-ip-addresses) |
| `WEB_GATEWAY_SECRET` | empty | Shared with the web app's server, which calls the API for its visitors: with it the per-network limits and the logs use the visitor's address (`X-Client-Ip`), not the server's. At least 32 characters. Empty: those headers are ignored |
| `CANCELLATION_FEE_TK` | `30` | Fee in Tk a rider pays the driver for cancelling after the free window (`0` = no fee). `CANCELLATION_FEE_TK_BIKE`, `_CAR`, `_CNG` override it per vehicle type |
| `CANCEL_FREE_WINDOW_SECONDS`, `CANCEL_ETA_GROWTH_SECONDS` | `120`, `300` | Free cancel for this long after a driver accepted, or when the driver's pickup ETA grew by this much |
| `PICKUP_ETA_SPEED_KMH` | `20` | Average speed behind the straight-line pickup ETA stored when a driver accepts |
| `TRAVEL_SPEED_KMH_BIKE`, `_CAR`, `_CNG` | `30`, `30`, `22` | Free-flow speed of each vehicle type, for the predicted trip minutes of a quote ([fare formula](#the-fare-formula)) |
| `TRAFFIC_PEAK_HOURS`, `TRAFFIC_PEAK_FACTOR` | `7-10,17-21`, `1.6` | Dhaka rush hours (UTC+6) and how much slower trips are then |
| `SURGE_ENABLED`, `SURGE_STEP` | `false`, `0.25` | Surge from open requests vs online drivers near the pickup; off means always 1.0. `SURGE_STEP` is added per extra request per driver; the surge never goes above 1.5 |
| `FLOOD_CORRIDOR_METERS`, `DEEP_WATER_DEFAULT_HOURS` | `50`, `3` | A route within this many metres of confirmed deep water is not offered to a BIKE; a DEEP_WATER zone rule lasts this many hours when no `ends_at` is sent ([flood check](#flood-route-check-and-zone-rules)) |
| `REDIS_URL` | empty | Optional. `redis://` or `rediss://` URL (e.g. a free Upstash database). Set: live driver locations and socket tickets live in Redis and several API instances share them. Empty: they stay in memory (local development, tests, one free Render instance) |
| `REALTIME_STALE_SECONDS` | `15` | A driver silent this long leaves the available-drivers sets (swept every 5 s) |
| `DISPATCH_ENABLED` | `true` | `true`: a booked ride is offered to nearby drivers one by one, then to a wave ([Dispatch](#dispatch-siam-srcmodulesdispatch)). `false`: the old pull model, every driver sees the open rides within 3 km and any of them can accept |
| `WOMEN_ONLY_SHARING_ENABLED` | `false` | `true`: women may say so (`PUT /users/me/gender`) and book a shared ride for women only (R16, FR-SH-9). Off until the team's policy review; while off, no gender is collected |
| `DISPATCH_OFFER_SECONDS` | `12` | How long one offer stays open before it expires and the next driver is asked (3 to 120) |
| `DISPATCH_SEQUENTIAL_OFFERS`, `DISPATCH_WAVE_SIZE` | `3`, `3` | Offers made one at a time, then how many drivers the wave asks together |
| `DISPATCH_RADIUS_KM`, `DISPATCH_WIDE_RADIUS_KM` | `3`, `5` | Drivers are searched within the radius; with fewer than 5 eligible drivers, within the wide radius. The pickup ETA uses `PICKUP_ETA_SPEED_KMH` |
| `REDIS_HOST`, `REDIS_PORT` | `localhost`, `6379` | Not used by the code |

The API checks the required values at start-up (`src/config/env.validation.ts`) and refuses to start if one is missing. Values set in the shell win over `.env`, so `PORT=3100 pnpm start:dev` works for a one-off change.

## Logging in

### Demo accounts

They come with the database image. Every password is `Bhorsha@123`, and you log in with the phone number. The full list (13 accounts) and demo scenarios are in [main README §20](../README.md#20-getting-started).

| Role | Name | Phone |
|---|---|---|
| ADMIN | Bhorsha Admin | `+8801700000001` |
| SUPPORT | Farhana Islam | `+8801700000002` |
| RIDER | Nusrat Jahan | `+8801711000003` |
| DRIVER (car, verified) | Karim Mia | `+8801911000005` |
| DRIVER (bike, not verified) | Shakil Khan | `+8801311000008` |

### Get a token and use it

```bash
curl -X POST http://localhost:3000/api/v1/auth/login -H "Content-Type: application/json" -d '{"phone":"+8801700000001","password":"Bhorsha@123"}'
```

The answer holds `data.accessToken` (15 minutes) and `data.refreshToken` (30 days). Send the access token on every other request:

```bash
curl http://localhost:3000/api/v1/users -H "Authorization: Bearer PASTE_THE_TOKEN_HERE"
```

**In Swagger:** run `POST /auth/login`, copy `accessToken`, click **Authorize** at the top, paste it (without the word `Bearer`) and close the dialog. Every request you try after that carries the token.

- An access token lasts `JWT_ACCESS_TTL` (15 minutes). After that you get 401 `Access token expired`: send the refresh token to `POST /auth/refresh` for a new pair. Each refresh token works once. Sending a spent one again logs that device out, because someone else may have a copy. The exception is the same token sent again within 30 seconds, before the new one was used: that is the app retrying a refresh whose answer never arrived, and it gets a new pair.
- New riders and drivers sign up in two steps: `POST /auth/otp` with `purpose: SIGN_UP` texts a 6-digit code, then `POST /auth/register` with that code as `otp`. Locally the code is in the API log and in Mailpit (http://localhost:8025). Admin and Support Officer accounts are created by an admin with `POST /users`.
- A forgotten password: `POST /auth/otp` with `purpose: PASSWORD_RESET`, then `POST /auth/password/reset`. Every device of the account is logged out.
- Every login is a session (one per device). `POST /auth/logout` ends this device's session. A driver can be logged in on one device: logging in on another logs the first out at its next request.
- Each developer has their own `JWT_ACCESS_SECRET`, so a token from one computer doesn't work on another.

### Limits on logins and codes (README §18)

| What | Limit | Answer |
|---|---|---|
| Wrong passwords | 5 per phone and 30 per network in 15 minutes (a network is an IPv4 address or an IPv6 /64) | 429 `TOO_MANY_REQUESTS` with `details.retryAfterSeconds` and a `Retry-After` header |
| Phone codes | 1 a minute and 5 an hour per phone; 30 an hour per network | 429, as above |
| One code | 5 minutes, 5 tries; only the newest code of a phone counts | 400 `OTP_INVALID` with `details.triesLeft` |

A login try is written down before its password is checked, and so is a code request before its limits are counted. That way requests sent at the same moment count against each other: 12 wrong passwords at once get no more than 5 checks. The answers never tell who has an account. A sign-up code requested for a phone that already has one texts its owner a note instead of a code, and a reset for a phone with no account texts nothing. In both cases the answer is the same 202.

Trade-offs: anyone can make a phone wait 15 minutes by sending 5 wrong passwords for it. The owner can still reset the password, which clears the count. Access tokens issued before sessions existed (before this version) are refused, so everyone logs in once after the upgrade.

### How access is checked

Two global guards run on every request, in this order:

1. **JwtAuthGuard** checks who you are. Every route needs a valid Bearer token, except routes marked `@Public()` (`GET /` and the sign-up, login, refresh and password-reset routes under `/auth`). The guard reloads the user and the token's session from the database on every request, so a role change, a deactivation or a logout applies at once, even to a token that was issued earlier.
2. **RolesGuard** checks what you may do. A route marked `@Roles(Role.ADMIN)` is open only to admins, with no implicit pass for other roles. A route without `@Roles()` is open to any logged-in user, and its service decides who may act (for example, only the owner of a vehicle can edit it).

| Answer | Meaning |
|---|---|
| 401 `Missing or invalid access token` | No token, a broken one, or one signed with another secret |
| 401 `Access token expired` | Log in again |
| 401 `Account not found or deactivated` | The account behind the token was deactivated |
| 401 `Logged out: …` | The token's session ended: a logout, a driver's login on another device, a password reset, or a refresh token used twice |
| 403 `You do not have permission to do this` | Logged in, but the route needs another role |

After the guards, `request.user` is `{ id, role, suspendedUntil, sessionId }` (no `sessionId` with the dev `x-user-id` header).

### The `x-user-id` header (dev only)

Before login existed, endpoints read the user from an `x-user-id` header. While you build and test, you can keep doing that:

- With `ALLOW_X_USER_ID=true` in `.env`, a request **without** an `Authorization` header may send `x-user-id: 5` instead. The user is still loaded from the database, so the role is the real one and deactivated accounts are refused.
- A Bearer token always wins when both are sent.
- It never works when `NODE_ENV=production`. The API logs a warning at start-up while the flag is on.
- **Set it to `false` for the demo and the submission.** Anyone can type any id into a header.

## How requests and errors look

- Every route is under `/api/v1`.
- Request bodies and query strings are checked against a DTO. Unknown fields are refused with 400.
- Money is in **Tk** in every request and response (up to 2 decimals); the database stores whole paisa (Tk 1 = 100 paisa). Times are UTC.
- `password_hash` never appears in a response.
- Every response has an `X-Request-Id` header, and an error repeats it as `meta.requestId`. Its first 8 characters are the reference code a user can quote to Support.

**Success** (the response envelope from `TransformInterceptor`):

```json
{ "success": true, "message": "OK", "data": { "id": 7, "fullName": "Rahim Uddin" }, "meta": {} }
```

`message` is `Created` for a 201. A 204 has no body. Lists are paginated with `?page=1&limit=10` (`limit` is at most 50) and put the page in `meta`:

```json
{ "success": true, "message": "OK", "data": [ ... ], "meta": { "page": 1, "limit": 10, "total": 42 } }
```

**Errors** (one global filter, `src/common/filters/all-exceptions.filter.ts`):

```json
{
  "success": false,
  "error": { "code": "CONFLICT", "message": "Phone number already registered", "details": null },
  "meta": { "requestId": "1b560729-d131-44e0-9533-d167af2c585a" }
}
```

A failed validation lists every field:

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Validation failed",
    "details": [
      { "field": "phone", "messages": ["phone must look like +8801712345678"] },
      { "field": "password", "messages": ["password must be longer than or equal to 8 characters"] }
    ]
  },
  "meta": { "requestId": "…" }
}
```

| HTTP | `error.code` | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | The body or query doesn't match the DTO; `details` lists the fields |
| 400 | `BAD_REQUEST` | Other bad input, such as a non-numeric id, or a number the database can't hold (an id above 2147483647) |
| 401 | `UNAUTHORIZED` | Not logged in (see the table above) |
| 403 | `FORBIDDEN` | Wrong role, someone else's resource, or a deactivated account at login |
| 404 | `NOT_FOUND` | No such record or route |
| 409 | `CONFLICT` | A database rule refused the change: a taken phone, email, licence or registration number, a full ride, a wrong ride state, a fare above the legal ceiling |
| 409 | `BUSY` | Deadlock or lock timeout; retry the request |
| 500 | `INTERNAL_SERVER_ERROR` | A bug. The body never contains the stack trace or SQL; the server log has them, under the same `requestId`, and the request log has the request |

The filter turns PostgreSQL errors 23505, 23503 and 23514 into these 409s by constraint name. The friendly messages come from [databaseSQL.md §10](doc/databaseSQL.md#10-error-map-for-the-global-exception-filter) and live in `src/common/filters/database-error.map.ts`. Values the database can't parse (22003 out of range, 22P02 wrong format) become 400.

### The request log

The API saves one row per request in `request_logs` (`src/modules/audit/request-log.middleware.ts`), about a second after the answer, so Support can see what happened when someone reports a problem.

- **Saved:** who (the logged-in user), what they did (the route, which Support reads in plain words such as "Accepted the ride"), which ride, the status, the error code and message the user saw, how long it took, the IP address and the app (user agent).
- **Never saved:** request and response bodies, query strings, headers, and anything typed into a path that isn't a word or a numeric ID (it shows as `:x`). So no passwords, PINs, tokens, phone numbers or locations.
- **Not saved at all:** the health check, and driver location updates that succeeded (one every few seconds per driver). Requests without a user are saved up to 120 a minute, so traffic from outside can't fill the table.
- **A ride only for a logged-in user:** a request is tied to a ride only when its user is known, so nobody can add rows to someone else's ride.
- **Reading it (Support+):** `GET /cases/:id/logs` tells the story of a case: every request on its ride, and what the reporter did in the 24 hours before reporting, oldest first, failed steps included. `GET /request-logs` finds a request by its reference code (`?requestId=1b560729`), a user, a ride or failures. Only admins see the IP address and app, and every `GET /request-logs` lookup is written to `audit_logs` (`VIEW_REQUEST_LOGS`).
- **Kept** for `REQUEST_LOG_RETENTION_DAYS` (90 days by default). Rows are never edited.

## Endpoints

134 routes: the 54 of §26 and the ones the later features added, all listed below. Swagger has the request and response fields of each one. "Access" is what §26 specifies. To test them all, see [doc/API-TESTING.md](doc/API-TESTING.md): one command (`pnpm test:endpoints`) or a step-by-step Swagger walkthrough.

### Admin: Siam (`src/modules/identity`, `src/modules/pricing`)

| Method | Path | Access | What it does |
|---|---|---|---|
| POST | `/auth/otp` | Public | Text a 6-digit code to a phone (`SIGN_UP` or `PASSWORD_RESET`); 202 whether or not the phone has an account |
| POST | `/auth/register` | Public | Register a rider, or a driver with `licenceNo`, with the texted code as `otp`. A driver's user and driver profile are created in one transaction |
| POST | `/auth/login` | Public | Phone and password (optional `deviceId`, `deviceName`); returns an access token and a refresh token. A driver's other devices are logged out |
| POST | `/auth/refresh` | Public | A refresh token for a new access and refresh token |
| POST | `/auth/logout` | Logged in | End this device's session |
| POST | `/auth/password/reset` | Public | Phone, texted code and `newPassword`; every device is logged out |
| GET | `/users/me/emergency-contact` | Logged in | Your emergency contact, or `null` |
| PUT | `/users/me/emergency-contact` | Logged in | Save `name`, `phone` (not your own) and an optional `relation`: the person an SOS alerts |
| DELETE | `/users/me/emergency-contact` | Logged in | Remove it |
| GET | `/users` | Admin | List users; filter `role` and `status` (`ACTIVE`, `SUSPENDED`, `DEACTIVATED`) |
| GET | `/users/:id` | Admin | One user |
| POST | `/users` | Admin | Create an Admin or Support Officer account |
| PATCH | `/users/:id` | Owner or Admin | Owner: `fullName`, `email`. Admin also: `role`, `isActive`, `suspendedUntil`. Nobody can switch into or out of DRIVER, and an admin can't demote, deactivate or suspend themselves |
| DELETE | `/users/:id` | Admin | Deactivate (never deletes); a driver is also set OFFLINE |
| GET | `/drivers` | Admin | List drivers; filter `verification`. The PENDING queue is oldest first |
| PATCH | `/drivers/:id/verify` | Admin | `VERIFIED`, or `REJECTED` with a `rejectionReason`. Rejecting also sets the driver OFFLINE |
| GET | `/fare-rules` | Admin | The current fare rule for each vehicle type |
| GET | `/fare-rules/history` | Admin | Every version of the fare rules, newest first (`?vehicleType=` for one type) |
| PATCH | `/fare-rules/:id` | Admin | Change `baseTk`, `perKmTk`, `perMinTk` or `shareDiscountPercent` (amounts in Tk). The change closes the current rule and starts a new version (new `id`); an older id → 409. Above the legal ceiling → 409; the ceiling itself can't be changed → 400 |

### Driver: Sumaiya Akter Roshni (`src/modules/fleet`, `trips`, `sharing`, flood reports in `flood`, case evidence in `trust`)

| Method | Path | Access | What it does |
|---|---|---|---|
| GET | `/drivers/me` | Driver | Own driver profile |
| PATCH | `/drivers/me/status` | Driver | Go `ONLINE` or `OFFLINE`; only a verified driver can go online |
| PUT | `/drivers/me/location` | Driver | Post the current location |
| GET | `/drivers/me/documents` | Driver | My papers: a checklist (licence, NID, and registration, fitness and tax token per vehicle), each `MISSING`, `PENDING`, `APPROVED` or `REJECTED` with the reason |
| POST | `/drivers/me/documents` | Driver | Upload a paper (multipart `file` + `type`, `vehicle_id` for vehicle papers): JPEG, PNG or PDF up to 2 MB, checked by content; 20 an hour |
| GET | `/drivers/:id/documents` | Admin, Support | A driver's checklist, vehicles (type and plate, to compare with the papers) and every upload, before `PATCH /drivers/:id/verify` |
| GET | `/driver-documents` | Admin, Support | The review queue (`status`, default `PENDING`), oldest first |
| GET | `/driver-documents/:id/file` | Owner driver, Admin, Support | Download the file (another driver gets 404) |
| PATCH | `/driver-documents/:id` | Admin | `APPROVED` or `REJECTED` (a note is required to reject) |
| GET | `/drivers/me/heading-home` | Driver | Is "heading home" on, and how many of today's 2 uses are left |
| POST | `/drivers/me/heading-home` | Driver | Turn it on with `lat`, `lng` (and a `label`): only rides towards there are offered. 409 when it is already on or both uses of today are spent |
| DELETE | `/drivers/me/heading-home` | Driver | Turn it off (the use still counts) |
| POST | `/vehicles` | Driver | Add a vehicle; seats come from the type |
| GET | `/vehicles/my` | Driver | Own vehicles |
| GET | `/vehicles/:id` | Owner driver | One vehicle |
| PATCH | `/vehicles/:id` | Owner driver | Update a vehicle |
| DELETE | `/vehicles/:id` | Owner driver | Soft delete; 409 if it's on an active ride or open offer |
| GET | `/rides/open` | Driver | With dispatch on: only the rides offered to you right now (each with an `offer`, see [Dispatch](#dispatch-siam-srcmodulesdispatch)). With `DISPATCH_ENABLED=false`: open requests within 3 km |
| POST | `/rides/:id/accept` | Driver | Accept. With dispatch on you need an open offer of this ride (409 otherwise); the first accept wins (row lock), the others get 409 |
| GET | `/dispatch/offers/my` | Driver | The offer you hold now (at most one): fare, trip distance and time, pickup ETA, coarse destination, `expiresAt` |
| POST | `/dispatch/offers/:id/decline` | Driver | Turn an offer down; the search moves on to the next driver at once (409 when it already ran out or was taken) |
| POST | `/rides/:id/arrive` | Assigned driver | Arrived at the next pickup |
| POST | `/rides/:id/passengers/:pid/pickup` | Assigned driver | Pick up with the passenger's PIN; after 5 wrong PINs in 5 minutes the next tries wait (429) |
| POST | `/rides/:id/passengers/:pid/dropoff` | Assigned driver | Drop off; the ride completes after the last one. A trip over 1.5 times its predicted time also pays the driver jam protection (`jamProtectionTk`) |
| POST | `/rides/:id/passengers/:pid/no-show` | Assigned driver | After 5 minutes at the pickup, close a missing rider's seat as NO_SHOW and free it |
| POST | `/rides/:id/passengers/:pid/change` | Assigned driver | Within 30 minutes of a cash drop-off, record change the driver couldn't give: it becomes the rider's ride credit and the driver's dues |
| POST | `/route-offers` | Driver | Publish a going-this-way route with free seats |
| GET | `/route-offers/my` | Driver | My open offer, or `null`. An offer riders joined became a ride and ends with it |
| DELETE | `/route-offers/:id` | Owner driver | Withdraw an offer |
| POST | `/rides/:id/invites` | Assigned driver | Invite a waiting rider going the same way (core feature) |
| POST | `/rides/:id/share-prompt` | Assigned driver | Ask my solo rider to open the ride for sharing (CAR or CNG, once per ride, only when the shared fare is lower) |
| GET | `/rides/:id/share-prompt` | The ride's driver and rider | The question: `PENDING` with `seconds_left`, `ACCEPTED`, `DECLINED` or `EXPIRED` |
| POST | `/share-prompts/:id/accept` | The asked rider | Yes within 60 s: the ride becomes shared and my fare drops to the shared fare at once |
| POST | `/share-prompts/:id/decline` | The asked rider | No: nothing changes and nothing counts against me |
| POST | `/flood-reports` | Rider, Driver | Report deep water where I am (`lat`, `lng`, an optional `note`). 409 when a live report is within 100 m (vote on it instead); 5 an hour |
| GET | `/flood-reports/nearby?lat=&lng=&radius_km=` | Logged in | Live reports nearest first: `confirmed`, net `confirmations` of 3 needed, `voting_open`, my vote, distance; no reporter details |
| POST | `/flood-reports/:id/votes` | Rider, Driver | `CONFIRM` or `DENY` with where I am: once, within 500 m (403 beyond), in the report's first 60 minutes, not on my own report |
| GET | `/flood-reports?active=` | Admin, Support | Every report newest first, with the reporter, the counts and any removal |
| DELETE | `/flood-reports/:id` | Admin | Remove a false report with a `reason`: it stops blocking at once and stays on record (409 when already removed) |
| POST | `/cases/:id/evidence` | The case's reporter, Support, Admin | Attach a photo or document (multipart `file`, optional `caption`): JPEG, PNG or PDF up to 2 MB, checked by content; only while the case is open, at most 10 a case; 20 an hour |
| GET | `/cases/:id/evidence` | The case's reporter, Support, Admin | The case's files, oldest first, each with its SHA-256 |
| GET | `/cases/:id/evidence/:evidenceId/file` | The case's reporter, Support, Admin | Download one file |
| GET | `/cases/:id/evidence-pack` | Support, Admin | The whole case as one PDF: parties, ride and passengers, strikes, audit history and every file (pictures drawn in) |
| POST | `/rides/:id/breakdown` | Driver of the ride | My vehicle broke down (`lat`, `lng`, optional `note`): only in progress with someone on board; the ride waits for another driver and nearby drivers get `ride:handover`; 3 a day |
| GET | `/handovers/open` | Driver (online) | Broken-down rides near me that I may take over |
| POST | `/rides/:id/handover/accept` | Driver | Take the ride over: the first driver wins, at the same fares, with every passenger (409 for the others) |
| GET | `/rides/:id/handover` | Its riders and drivers, Support, Admin | `NONE`, `WAITING` (with `seconds_left`), `TAKEN` or `FAILED`, and each driver's leg |
| POST | `/rides/:id/chat` | The ride's riders and driver | Write in the chat (`text`; the driver adds `rider_id`): phone numbers and emails are hidden; only while the ride is under way; 20 a minute |
| GET | `/rides/:id/chat` | The rider; the driver and staff with `rider_id` | One seat's thread, oldest first (`after_id` for newer ones only) |
| GET | `/track/:token` | Public (the link in the SOS text) | Where the person who sent an SOS is: the driver's live position while they are on the ride, and where the SOS was sent; the vehicle; 999. A page in a browser, JSON for an app. 410 after 2 hours |
| GET | `/users/me/gender` | Logged in | Your self-declared gender and whether you can choose women-only sharing (`available`, `eligible`) |
| PUT | `/users/me/gender` | Rider | Say your gender (`FEMALE`, `MALE`, `OTHER` or `null`), only for women-only sharing; never shown to anyone. 400 while switched off; 409 while on a women-only ride |

### Rider: Numman (`src/modules/trips`, `sharing`, `pricing`, `safety`, `notify`)

| Method | Path | Access | What it does |
|---|---|---|---|
| GET | `/rides/quote` | Rider | Fare for a trip before booking, with `predicted_minutes`, `per_min_bdt`, `surge_multiplier` and `surge_label`; nothing is stored. Send `origin_lat` and `origin_lng` to measure surge around the pickup; add `dest_lat` and `dest_lng` to run the flood check (`vehicle_types_offered`, `blocked`) |
| POST | `/rides` | Rider | Book a solo or shared ride with a locked fare. 422 with the reason when the vehicle type is banned on the route ([flood check](#flood-route-check-and-zone-rules)). With dispatch on the search for a driver starts at once (`dispatch_status` `SEARCHING`). `women_only: true` with `is_shared` books a ride only women may join (R16, when switched on) |
| POST | `/rides/:id/dispatch/retry` | Rider who booked | Search again after "no drivers" (`dispatch_status` `NO_DRIVERS`); 403 for anyone else, 409 when the ride is not in that state |
| GET | `/rides/my` | Rider or driver | Own rides |
| GET | `/rides` | Support+ | All rides; filter by status and date |
| GET | `/rides/:id` | Passenger, driver or Support+ | One ride, with the driver's first name, average stars and number plate, so the riders find the right vehicle. Never a phone number. A seat that was dropped off has `payment`: the cash the driver takes, and what bKash and ride credit paid |
| GET | `/rides/:id/cancel-fee` | Rider on the ride | What cancelling the seat would cost right now: fee or free, and why. Changes nothing |
| POST | `/rides/:id/cancel` | Passenger or driver | Cancel own seat or the ride. The answer has a `cancellation` part: fee charged or not, how much, and why |
| POST | `/rides/:id/payment` | Rider on the ride | Pay the locked fare by bKash: returns a `checkoutUrl`; the fare is held until the drop-off |
| GET | `/route-offers/nearby` | Rider | Offers that fit the rider's trip, with the driver's first name and stars |
| POST | `/join-requests` | Rider | Ask to join a shared ride or route offer (422 when the ride's vehicle type is banned on your route) |
| GET | `/join-requests/my` | Rider or driver | Requests sent or received, with the first name and stars of both sides |
| POST | `/join-requests/:id/accept` | Other party | Accept; runs the seat transaction |
| POST | `/join-requests/:id/decline` | Other party | Decline |
| POST | `/ratings` | Passenger or driver | Rate the driver or a co-rider |
| POST | `/rides/:id/sos` | Passenger or driver | Alert ops live, the safety inbox by email and your emergency contact by SMS with a live-tracking link; the answer has the link and the 999 shortcut (R15) |
| POST | `/sos` | Any user | General SOS (extra, not in §26), with the same alerts. Both SOS routes together: 5 alerts that went out in 10 minutes, then 429 |
| GET | `/sos` | Support+ | The SOS alerts, newest first: who and their phone number, the ride with the driver and plate of that moment, where they are now, and whether the email and the SMS went out. New ones arrive on the ops socket as `sos:alert`; `page` and `limit` |

### Support: Anyka (`src/modules/trust`, `src/modules/audit`)

| Method | Path | Access | What it does |
|---|---|---|---|
| GET | `/dispatch/attempts` | Support+ | The dispatch inspector: offers made to drivers, newest first (`rideId`, `driverId`, `status`, `limit`, `cursor`) |
| GET | `/dispatch/rides/:rideId` | Support+ | One ride's dispatch: its state and every offer made, oldest first |
| POST | `/cases` | Any user | Report an overcharge, a safety issue or a co-rider |
| GET | `/cases` | Support+ | Case queue; filter by status |
| GET | `/cases/my` | Any user | The cases I reported, newest first, with how many files each has |
| GET | `/cases/:id` | Reporter or Support+ | One case |
| PATCH | `/cases/:id` | Support+ | Assign, add notes, resolve |
| DELETE | `/cases/:id` | Reporter or Support+ | Withdraw a case |
| GET | `/cases/:id/logs` | Support+ | What happened in the app around a case, in plain words: the ride's requests and the reporter's last 24 hours |
| POST | `/strikes` | Support+ | Issue a strike |
| GET | `/strikes` | Support+ | List strikes |
| GET | `/strikes/my` | Any user | My strikes, newest first, each with its appeal |
| GET | `/strikes/:id` | Struck user or Support+ | One strike |
| PATCH | `/strikes/:id` | Support+ | Edit the reason or expiry |
| DELETE | `/strikes/:id` | Support+ | Revoke a strike |
| POST | `/strikes/:id/appeals` | Struck user | Appeal a strike |
| GET | `/appeals` | Support+ | List appeals with their strikes; filter by status |
| PATCH | `/appeals/:id` | Support+ | Decide an appeal; 403 for the officer who issued the strike |
| GET | `/users/me/suspensions` | Any user | Your own suspensions, newest first (`active`, `endsAt`, `liftedReason`, the `strikeIds` behind each). None is `active` once an admin has freed the account |
| GET | `/users/:id/suspensions` | Support+ | The same for one user; `page` and `limit` |
| GET | `/audit-logs` | Support+ | Filter by user, entity and date |
| GET | `/audit-logs/:id` | Support+ | One entry |
| GET | `/request-logs` | Support+ | Every request, newest first: by reference code, user, ride or failures. IP and app for admins only |

### Money: Siam (`src/modules/ledger`)

Every taka moves through a double-entry ledger (README §14): each money event is one transfer whose lines sum to zero. Amounts are in Tk with two decimals. Routes marked **idempotent** take an `Idempotency-Key` header, so a retry returns the first answer instead of paying twice.

| Method | Path | Access | What it does |
|---|---|---|---|
| GET | `/drivers/me/earnings` | Driver | Earnings and dues (the platform's share of cash fares, plus change owed to riders), with their entries. `rideEarnings` (for `from`/`to`, default all time) adds the cancellation fees earned, the cash fares collected, the commission on them and the net cash earnings, counted from the ride rows because cash a driver holds is not posted |
| POST | `/drivers/me/dues/settle` | Driver | Pay the dues by bKash; idempotent. `returnTo: "DRIVER_APP"` sends the checkout back to `DRIVER_PAYMENT_RETURN_URL` instead of the web app |
| GET | `/riders/me/balance` | Rider | Ride credit (change a driver couldn't give) and unpaid fees |
| GET | `/payments/my` | Logged in | Own payments and their refunds |
| GET | `/payments/:id` | Payer or Support+ | One payment with its refunds |
| POST | `/payments/:id/confirm` | Payer | Back from the checkout: record the payment; idempotent |
| GET | `/payments` | Support+ | All payments; filter by status and purpose |
| POST | `/payments/:id/refund` | Support+ | Refund all or part of a payment; idempotent |
| POST | `/payments/refunds/:refundId/resolve` | Admin | Record the result of a refund bKash left unclear; idempotent |
| GET | `/payments/reconciliations` | Support+ | The nightly payment checks and their mismatches |
| POST | `/payments/reconciliations` | Admin | Run the check for one day now |
| GET | `/payments/fake-checkout/:ref` | Public | The test checkout page of the fake provider (`PAYMENT_PROVIDER=fake`) |
| GET | `/ledger/accounts` | Support+ | Platform account balances and the totals of user accounts |
| GET | `/ledger/transfers` | Support+ | Money events with their lines, newest first |
| GET | `/ledger/check` | Support+ | Transfers whose lines don't sum to zero; an empty list means the books balance (NFR-04) |

Support+ means Support Officer or Admin. The admin routes enforce their access with `@Roles()`. The other modules check access inside their services.

### The fare formula

The quote, the booking and every join request price a trip the same way (README §13), in paisa, from the fare rule in force now:

```
raw    = base + per_km x km beyond the base distance + per_min x predicted minutes
surged = raw x min(surge, 1.5)
solo   = min(surged, legal ceiling)
shared = min(solo x (1 - share discount), legal ceiling)
```

- **Fare rule versions.** `fare_rules` keeps history: an admin change closes the current row (`effective_to`) and inserts a new one (`PATCH /fare-rules/:id` answers with the new row and id; `GET /fare-rules/history` lists them all). The booking's `pricing_snapshot.fareRuleId` says which version priced it.
- **Predicted minutes.** `TravelTimeEstimator` (`pricing/travel-time.ts`) is a port. The default is route km / the vehicle type's speed x the peak factor in Dhaka rush hours; Barikoi or OSRM can replace it by changing one provider in `PricingModule`. The seeded per-minute rates are CAR Tk 1, CNG Tk 0.80 and BIKE Tk 0.50, so a 10 km car trip is Tk 260 plus about Tk 20 to 32 for its 20 to 32 minutes. The legal ceiling has no per-minute part.
- **Surge.** Open requests per ONLINE driver of the type within 3 km of the pickup: 1.0 up to one request per driver, then `SURGE_STEP` more for each extra one, never above 1.5, and still under the ceiling. Off by default (`SURGE_ENABLED=false`).
- **Jam protection.** At drop-off, if pickup to drop-off took more than 1.5 x the predicted minutes, the platform pays the driver `per_min x` the minutes beyond that line, at most half of that passenger's commission (ledger transfer `jam:<passengerId>`, once). The rider's price never changes.
- **Commission rate.** The rate in force when a ride is booked or a seat joined (`COMMISSION_BPS`) is written into `pricing_snapshot.commissionBps` and used at drop-off, so a later change of the setting doesn't touch an existing booking.

### Flood route check and zone rules: Siam (`src/modules/flood`)

README §15, FR-FL-2 and FR-FL-4. A **zone rule** bans some vehicle types in an area for a time window. `DEEP_WATER` is a confirmed flooded spot (bans BIKE, lasts 3 hours unless told otherwise); `DIRECTIVE` is a regulatory rule such as a holiday motorcycle ban (`vehicle_types` and `ends_at` required). The area is a circle (`center_lat`, `center_lng`, `radius_m`) or a simple polygon (`polygon`: 3 to 50 `{lat, lng}` corners whose edges do not cross). A rule applies from `starts_at` to `ends_at`; both must carry an explicit offset (`Z` or `+06:00`), a time without one is refused with 400. A PATCH checks the window only when it sends `starts_at` or `ends_at`, so an expired rule can still get a new `reason`. Expiry is checked in the query, so a lapsed or removed rule stops counting at once. `DELETE` is a soft removal (`removed_at`, `removed_by`): the row stays.

| Method | Path | Access | What it does |
|---|---|---|---|
| POST | `/zone-rules` | Admin, Support | Create a zone rule |
| GET | `/zone-rules?active=&kind=` | Admin, Support | List newest first. `active=true`: in force now; `active=false`: expired, removed or not started; `kind` filters |
| GET | `/zone-rules/active` | Public | Zones in force now, for the rider app map: kind, banned vehicle types, `area`, `ends_at`, `reason`; no staff ids |
| GET | `/zone-rules/:id` | Admin, Support | One rule, removed ones too |
| PATCH | `/zone-rules/:id` | Admin, Support | Change `vehicle_types`, `starts_at`, `ends_at` or `reason` (kind and area are fixed; 409 once removed) |
| DELETE | `/zone-rules/:id` | Admin, Support | Remove (soft); 409 when already removed |

**The corridor check.** The planned route is the straight segment from pickup to drop-off (`RoutePlanner` port: a Barikoi or OSRM polyline replaces `StraightLineRoutePlanner` in `FloodModule`). A vehicle type is blocked when the route comes within `FLOOD_CORRIDOR_METERS` (50 m) of the edge of confirmed deep water that bans it, or crosses an active `DIRECTIVE` zone that bans it (distances are flat-map metres, accurate at Dhaka's scale). Other vehicle types stay available. The check runs again when a driver invites a rider (`POST /rides/:id/invites`) and when a join request or invite is accepted, so a rule created in between is not missed (422 with the reason).

- `GET /rides/quote` with `origin_*` and `dest_*` returns `route_checked`, `vehicle_types_offered` and `blocked` (for example `{ "BIKE": "Deep water reported on the route near Moghbazar crossing" }`). Without a drop-off nothing is checked and every type is offered.
- `POST /rides` and `POST /join-requests` refuse a blocked vehicle type with 422 and the same reason (logged at info). Route offers are not checked (no rider route yet); invites and accepts are (above).

**Hazard sources.** `FloodHazardSource` is the port for "confirmed, unexpired deep water". The bound `CompositeFloodHazardSource` merges `ZoneRuleHazardSource` (active `DEEP_WATER` zone rules) and `ReportedFloodHazardSource`, the riders' and drivers' confirmed flood reports (R11, Roshni: see the [Driver endpoints](#driver-sumaiya-akter-roshni-srcmodulesfleet-trips-sharing-flood-reports-in-flood-case-evidence-in-trust)), so the quote and booking checks pick both up. Nothing notifies riders or drivers yet.

### Dispatch: Siam (`src/modules/dispatch`)

README §11 (FR-MA-1, FR-MA-2). A booked ride is offered to nearby drivers one by one; if the first 3 do not take it, the next 3 are asked together. `DISPATCH_ENABLED=false` switches all of this off and brings back the pull model.

**Flow.**

1. `POST /rides` commits the booking (the ride stays `REQUESTED`, `dispatch_status` `SEARCHING`), then the first offer goes out at once.
2. **Candidates.** The 15 nearest available drivers within 3 km (from the live location store, `LocationService.nearbyDrivers`); with fewer than 5 eligible ones, the same within 5 km. A driver must be verified, `ONLINE`, not suspended, within the dues limit, own a vehicle of the ride's type, have no active ride and no open offer (a driver is reserved while an offer is open: a unique index allows one `OFFERED` row per driver). A driver carries one ride at a time, so a shared booking needs no extra seat check. Ranking: shortest pickup ETA (straight-line distance at `PICKUP_ETA_SPEED_KMH`, until a road-routing provider exists), then the driver idle the longest (since their last finished ride), then the better average rating (unrated last), then the lower id.
3. **Offers.** Offer 1 goes to the best driver and is open `DISPATCH_OFFER_SECONDS` (12). A decline, or the end of the time, moves on to the next best driver at once. After 3 sequential offers without an accept, the next 3 drivers are asked together (a wave, same expiry). The first to accept wins; the other wave offers are `WITHDRAWN` and those drivers get `ride:offer:withdrawn`. When the wave ends too, or nobody suitable is in range, the search ends: `dispatch_status` is `NO_DRIVERS`, the ride stays `REQUESTED` and the rider can call `POST /rides/:id/dispatch/retry` (a new round, from the nearest driver). Suitable drivers in range who only hold another ride's offer do not end the search: the ride stays `SEARCHING` and the job tries again each second until the run's time limit below. Offer expiry is compared with the real clock (`clock_timestamp()`), so an accept that waited on a lock cannot pass after the offer ran out; the dues check runs on the dispatch transaction itself (no second pool connection). The rider's own cancel, or booking again, stops the search and withdraws open offers. Safety net: a run never lasts longer than `(DISPATCH_SEQUENTIAL_OFFERS + 1) x DISPATCH_OFFER_SECONDS x 2 + 60` seconds.
4. **Accept.** `POST /rides/:id/accept` succeeds only for a driver with an open (unexpired) offer of that ride, 409 otherwise. The ride row is locked, so of several drivers accepting at the same moment exactly one wins (`test/dispatch-concurrency-50.e2e-spec.ts` runs 50 at once). Dispatch lifts the old "booked within 10 minutes" window: the offer's expiry guards the accept.
5. **Re-dispatch.** When the driver cancels after accepting (ride `ACCEPTED` or `ARRIVED`, only the booking rider on it), the ride goes back to `REQUESTED` with no driver, its seat forgets the arrival and ETA, and a new round starts at once with priority (served first; offers carry `priority: true`). That driver is never offered the ride again (their `ACCEPTED` attempt stays on record) and `cancelled_by_driver_id` is set as before: the rider pays nothing. A ride with co-riders who joined, or a route a driver offered, is still cancelled as before. With dispatch off the ride ends `CANCELLED` as before.

**State** is in Postgres only, so a restart or a second API instance is safe: table `dispatch_attempts` (`ride_id`, `driver_id`, `round`, `sequence`, `mode` `SEQUENTIAL|WAVE`, `status` `OFFERED|ACCEPTED|DECLINED|EXPIRED|WITHDRAWN`, `distance_m`, `eta_seconds`, `offered_at`, `expires_at`, `responded_at`) and `rides.dispatch_status` (`NONE` when dispatch is off, `SEARCHING`, `ASSIGNED`, `NO_DRIVERS`, `CANCELLED`), `dispatch_round`, `dispatch_priority`, `dispatch_started_at`, `dispatch_finished_at`. `round` counts the runs of a ride (1, then 2 after a retry or a re-dispatch); `sequence` is the place of the offer in the run (1 to 3 one by one, 4 to 6 the wave). A job (`DispatchAdvance`, every second) claims rides whose offer ended with `FOR UPDATE SKIP LOCKED` and takes the next step; every transaction locks the ride row first, then its attempts. `GET /rides/:id` shows `dispatch_status`. When a driver cancel sends the ride back to `REQUESTED` (re-dispatch), the ride's still-`PENDING` join requests and driver invites become `EXPIRED` in the same transaction.

**What the driver sees before accepting (FR-MA-2).** The offer, from `GET /dispatch/offers/my`, `GET /rides/open` (as `offer`) and the `ride:offer` socket event:

```json
{ "offerId": 22, "rideId": 41, "round": 1, "sequence": 1, "mode": "SEQUENTIAL", "priority": false,
  "expiresAt": "2026-12-08T10:00:12.000Z", "expiresInSeconds": 12,
  "vehicleType": "CAR", "isShared": false, "seatsFree": 0,
  "destinationArea": { "lat": 23.79, "lng": 90.42, "approximate": true },
  "tripDistanceKm": 6.5, "predictedMinutes": 17, "fareTk": 185.5,
  "pickupDistanceKm": 1.23, "pickupEtaSeconds": 222 }
```

The destination is rounded to 2 decimals of a degree (about 1 km); the pickup, the drop-off coordinates, the address labels and the rider's name are not in it. The exact addresses come with the ride after accepting (`GET /rides/:id`). `GET /rides/open` keeps its old fields (`rideId`, `vehicleType`, `isShared`, `seatsFree`, `fareTk`, `distanceKm` = distance to the pickup) and adds `offer`.

**Socket events** (to `driver:{id}` in `/driver`; hints, the REST calls are the truth):

| Event | Payload |
|---|---|
| `ride:offer` | The offer above |
| `ride:offer:withdrawn` | `{ offerId, driverId, rideId, reason }`, `reason` is `EXPIRED` (ran out), `TAKEN` (another driver accepted), `CANCELLED` (the rider left) or `NO_DRIVERS` |

The rider's app gets the usual `ride:updated` when the search ends or the ride is accepted.

**Dispatch inspector (ops console).** Both for Support and Admin, in the usual `{ success, data, meta }` envelope.

- `GET /dispatch/attempts?rideId=&driverId=&status=&limit=&cursor=`: newest first; `limit` 1 to 100 (default 20); `cursor` is the id of the last row you have, and `meta.nextCursor` is the next one (`null` on the last page). Items: `{ id, rideId, driverId, driverName, round, sequence, mode, status, distanceM, etaSeconds, offeredAt, expiresAt, respondedAt }` (`respondedAt` is `null` while `OFFERED` and for `EXPIRED`).
- `GET /dispatch/rides/:rideId`: `{ rideId, rideStatus, dispatchStatus, startedAt, finishedAt, attempts: [...] }`, the attempts oldest first (the timeline), the same items. 404 for an unknown ride.

**Tests.** `src/modules/dispatch/*.spec.ts` (ranking and tie-breaks, radius widening, the 3 + wave sequence, expiry, decline, accept and withdraw, retry, the offer hiding addresses, the inspector's roles and query checks); `test/dispatch.e2e-spec.ts` (the whole flow through the API, re-dispatch, filters, inspector) and `test/dispatch-concurrency-50.e2e-spec.ts` (50 offered drivers accept one ride at once: exactly one wins). The offers run out by editing `expires_at` in the e2e tests, not by waiting 12 s.

### Live tracking and sockets: Siam (`src/modules/realtime`)

README §10. A rider follows the driver live over Socket.IO. **Commands never go through the socket** (accept, arrive, cancel stay on REST); socket events are hints that carry the ride `version`. A client drops an event whose version is not newer than the one it holds, and calls `GET /rides/:id` after a reconnect.

| Method | Path | Access | What it does |
|---|---|---|---|
| POST | `/realtime/ticket` | Logged in (with a token) | A one-time socket ticket, valid 60 s, bound to your user and login session: `{ ticket, expiresInSeconds }` |
| GET | `/ops/live` | Support+ | Snapshot for the ops map: online drivers (last location, vehicle types, current ride) and active rides (status, version) |
| GET | `/rides/:id/driver-location` | The ride's passengers, its driver, Support+ | The driver's last known position and its age: `{ rideId, rideStatus, rideVersion, driverId, lat, lng, at, ageSeconds }`. Anyone else gets 404, like a ride that does not exist |
| PUT | `/drivers/me/location` | Driver | Unchanged, plus optional `accuracyM` and `isMock`. 422 for accuracy worse than 50 m, a mock location, or a jump above 150 km/h from the last point (older than 60 s counts as no earlier point) |

**Connecting.** Namespaces on the API's own port (no `/api/v1` prefix; the path is the default `/socket.io`):

| Namespace | Who may connect | Joined on connect |
|---|---|---|
| `/driver` | Drivers | `driver:{userId}` (ride offers, chat messages and join requests) |
| `/rider` | Riders | `rider:{userId}` (chat messages and join requests) |
| `/ops` | Support, Admin | `ops:dhaka` (the one default city) |

```js
import { io } from 'socket.io-client';
const socket = io('https://api.example.com/rider', { auth: { token: accessToken } });   // or { ticket }
socket.on('connect_error', (e) => console.log(e.message, e.data?.status));               // 401 or 403
```

The handshake runs the same check as the HTTP guard (signature, expiry, then the user and the login session are read fresh: a revoked session or a deactivated user is refused), then checks the role of the namespace. Send the access token as `auth.token` (or an `Authorization: Bearer` header from a non-browser client), never in the URL. A web app that keeps its JWT in an httpOnly cookie calls `POST /realtime/ticket` from its server-side proxy and gives the ticket to the browser, which connects with `auth: { ticket }`. A ticket works once and then for nothing; an unknown, used or expired one is refused, and the session is checked again when it is used. Access tokens are checked at the handshake and again at every `ride:join`: a socket whose session ended is told so and closed at its next join. A logout closes that session's sockets at once, and every 60 s the API closes the sockets of any session that ended another way (another device, a reused refresh token, a deactivated account). Limits: 5 tickets a minute per login session and 10 a minute per user (429 with `Retry-After`), `ride:join` and `ride:leave` together 20 per socket per 10 s (then `{ ok: false, error, retryAfterSeconds }`), socket messages above 1 KB are refused, and `PUT /drivers/me/location` accepts one update per second per driver (429 with `Retry-After`). The limits are in memory, per API instance. In production `REDIS_URL` must be `rediss://` and `CORS_ORIGINS` must be set.

**Messages from the client** (with an acknowledgement callback; `/driver` and `/rider` only):

| Event | Payload | Answer |
|---|---|---|
| `ride:join` | `{ rideId: 8 }` | `{ ok: true, rideId, status, version }` or `{ ok: false, error }`. Only the ride's driver and its own live passengers (seat CONFIRMED or PICKED_UP) may join, only while the ride is not COMPLETED or CANCELLED. Not your ride, no such ride and a bad payload give the same refusal, so nothing leaks |
| `ride:leave` | `{ rideId: 8 }` | `{ ok: true, rideId }` |

**Events from the server:**

| Event | Sent to | Payload |
|---|---|---|
| `ride:updated` | `ride:{id}` in `/rider` and `/driver`, and `ops:dhaka` | `{ rideId, status, version, at }` after accept, arrive, pickup, drop-off, no-show and cancel |
| `driver:location` | `ride:{id}` of each active ride of the driver in `/rider`; `ops:dhaka` | `{ driverId, rideId, lat, lng, at }`. Only the driver's position: co-riders never get another rider's data. The ops copy carries the first active ride, or `null` |
| `ride:left` | one socket | `{ rideId }`. After a ride change the API checks who sits in `ride:{id}`: a rider whose seat ended (cancelled, dropped off, no-show), a replaced driver, and everyone when the ride is over are removed from the room and get this hint |
| `ride:offer` | `driver:{id}` in `/driver` | The offer (fare, trip, pickup ETA, coarse destination), see [Dispatch](#dispatch-siam-srcmodulesdispatch) |
| `join:updated` | the rider's and the driver's own rooms | `{ requestId }`: a join request or invite was made or answered. The other side has only seconds, so read `GET /join-requests/my` |
| `ride:offer:withdrawn` | `driver:{id}` in `/driver` | `{ offerId, driverId, rideId, reason }`: an offer closed without your answer |

**Server side.** `RealtimeService` (global) has `rideUpdated(rideId, status, version)`, `rideChanged(rideId)` (reads the status and version, never throws; the ride services call it after their commit), `driverLocation(...)`, `offerToDriver(driverId, payload)` and `offerWithdrawn(driverId, payload)`. `LocationService` has `nearbyDrivers(vehicleType, lat, lng, radiusKm, limit)` for dispatch.

**Redis keys** (or the in-memory twin, behind the `LocationStore` interface): `drivers:geo:{bike|car|cng}` (GEO set of available drivers: ONLINE with no active ride), `driver:{id}:state` (15 s TTL), `drivers:lastseen` (sorted set; every 5 s a sweep removes drivers not seen for `REALTIME_STALE_SECONDS` from the GEO sets), `socket:ticket:{hash}` (60 s). With `REDIS_URL`, `main.ts` also sets the Socket.IO Redis adapter, so a room event reaches sockets on every API instance. Postgres keeps `driver_profiles.last_lat/last_lng/last_location_at` as before.

**Breadcrumbs.** While a ride is IN_PROGRESS the driver's position is saved to `ride_breadcrumbs (ride_id, driver_id, lat, lng, recorded_at)` at most every 15 s. Plain lat/lng, no PostGIS; a daily job deletes rows older than `BREADCRUMB_RETENTION_DAYS` (default 90), 10 000 rows per statement.

## Project structure

```text
bhorsha/
├── src/
│   ├── main.ts                  starts the API and Swagger
│   ├── app.setup.ts             /api/v1 prefix, ValidationPipe, interceptors (shared with the e2e tests)
│   ├── app.module.ts            config, TypeORM (synchronize off), every module, the global filter
│   ├── common/
│   │   ├── decorators/          @Public(), @Roles(), @CurrentUser() (Siam); @CurrentUserId(), @ApiDriverDomain() (shared)
│   │   ├── dto/                 PaginationQueryDto (Roshni); Page<T>, @ApiPagination() (Siam); LIMIT_QUERY (Anyka)
│   │   ├── filters/             global exception filter and the PostgreSQL error map (Siam)
│   │   ├── guards/              JwtAuthGuard, RolesGuard (Siam); support-auth.ts (Anyka)
│   │   ├── interceptors/        timing, the response envelope and the audit interceptor (Roshni)
│   │   ├── middleware/          LoggerMiddleware: the request ID and the request log line (Roshni)
│   │   ├── input.ts             body checks for the support endpoints (Anyka)
│   │   ├── money.ts             Tk <-> paisa
│   │   └── transaction.ts       runInTransaction(); Tx lets two modules write in one transaction (the seat transaction)
│   ├── config/                  env validation (Numman)
│   ├── database/                data-source.ts for the TypeORM CLI, and migrations/ (pnpm migration:run)
│   └── modules/                 the modules of the architecture (root README section 8)
│       ├── identity/            users: auth, users, driver verification (Siam); User entity (Roshni)
│       ├── fleet/               driver_profiles, vehicles: own profile, status, location, vehicles (Roshni)
│       ├── pricing/             fare_rules: fare rules (Siam); the fare quote, PricingService (Numman)
│       ├── trips/               rides, ride_passengers, ratings: booking, cancel, ratings (Numman);
│       │                        open requests, accept, arrive, pickup, drop-off (Roshni)
│       ├── sharing/             route_offers, join_requests: nearby, join requests, the seat transaction
│       │                        (Numman); route offers, invites (Roshni)
│       ├── safety/              sos_events: SOS to ops, the safety inbox and the emergency contact (Numman; SMS and tracking link: Roshni, R15)
│       ├── trust/               support_cases, strikes, appeals (Anyka)
│       ├── audit/               audit_logs (Anyka); request_logs, saved by RequestLogMiddleware (Siam)
│       ├── notify/              no table: email through SMTP (Numman)
│       ├── flood/               zone_rules: zone rules, flood corridor check, hazard source port (Siam, S12)
│       ├── realtime/            ride_breadcrumbs: live locations, Socket.IO gateways, /ops/live (Siam, S9)
│       └── dispatch/            dispatch_attempts: offers to nearby drivers, one by one then a wave (Siam, S10)
├── test/                        end-to-end tests (Vitest + Supertest)
├── doc/                         databaseSQL.md, draw.io diagrams, setup photos
├── Dockerfile                   the API as an image
├── docker-compose.yml           PostgreSQL 16 (siam001/bhorsha-db:2.0.0) and Mailpit; with --profile app also the API and the web app
└── .env.example                 copy to .env
```

Every module lives in `src/modules/` (the architecture's layout, §9) and follows its boundary rules (root README §8):

- A module's tables are written only by that module (doc/databaseSQL.md section 1 lists who owns what).
- To use another module, a module imports it and calls a service it exports. `trips` and `sharing` use `fleet`'s `DriversService` and `VehiclesService` and `pricing`'s `PricingService`. `sharing` and `safety` use `trips`'s `RidesService`. `safety` sends its email through `notify`.
- The seat transaction is one transaction across two modules. `sharing` runs it and writes `route_offers` and `join_requests`. `trips` writes `rides` and `ride_passengers` through `RidesService`, which receives the same `Tx` (`common/transaction.ts`).

Two things about route order matter:

- In `TripsModule`, `DriverRidesController` must stay before `RidesController`. Otherwise `GET /rides/:id` would catch `GET /rides/open`.
- The module order in `app.module.ts` is the order Swagger lists its groups (Driver Domain, then the admin groups, then Support).

## Adding an endpoint

1. **DTO.** One class per body or query, with class-validator rules and `@ApiProperty()` on every field (the Swagger CLI plugin is off, so Swagger only shows decorated fields). List queries extend `PaginationQueryDto`.
2. **Access.** Add `@Roles(Role.ADMIN)` (or other roles) if only some roles may call it. Add `@Public()` only for routes anyone may call without logging in. Read the caller with `@CurrentUser()` (the whole user) or `@CurrentUserId()` (the id). Never read `x-user-id` yourself.
3. **Errors.** Throw Nest exceptions (`NotFoundException`, `ConflictException`, …). Don't catch unique or check violations just to rethrow them: the global filter already turns them into 409 with the right message. Add new constraint names to `database-error.map.ts`.
4. **Responses.** Return plain data; the interceptor wraps it in the envelope. For lists, return `{ data, meta: { page, limit, total } }` and add `@ApiPagination()`. Never return `passwordHash` or a PIN; build the response from the fields you mean to send.
5. **Transactions.** Use a `QueryRunner` or `dataSource.transaction()`, and take locks in the order of [databaseSQL.md §9](doc/databaseSQL.md#9-transactions-the-api-must-run).
6. **Wire it.** Register the entity with `TypeOrmModule.forFeature()` in your module, and the module in `app.module.ts`. Entity columns must match the real table in databaseSQL.md, because `synchronize` is off. A new table or column is a new file in `src/database/migrations/`. Give the route its plain words in `src/modules/audit/request-actions.ts` (what Support reads in the request log); a unit test fails until every route has them.
7. **Test.** Put a `*.spec.ts` next to the service, add an `it` for the endpoint to `test/all-endpoints.e2e-spec.ts`, and run `pnpm test`, `pnpm test:endpoints`, `pnpm lint` and `pnpm build` before you push.

## Free hosting

The API can run for free on Render with the database on Neon. [doc/DEPLOY.md](doc/DEPLOY.md) has the steps. `render.yaml` at the repo root sets up Render, and `scripts/load-hosted-db.sh` loads the tables and demo data into Neon.

## Scripts and tests

| Command | Does |
|---|---|
| `pnpm start:dev` | Run the API and restart on changes |
| `pnpm start:debug` | Same, with the Node debugger |
| `pnpm build`, then `pnpm start:prod` | Compile to `dist/` and run it |
| `pnpm lint` | oxlint (type-aware) on `src/` and `test/` |
| `pnpm format` | Prettier on `src/` and `test/` |
| `pnpm migration:run` | Build, then apply the migrations the image does not have (see step 4). `migration:show` lists them; `migration:revert` undoes the last one. `pnpm migration:run:prod` does the same on the already-built `dist/` without building (used on Render) |
| `pnpm test` | Unit tests (`src/**/*.spec.ts`, Vitest); no database needed |
| `pnpm test:cov` | Unit tests with coverage |
| `pnpm test:e2e` | End-to-end tests (`test/*.e2e-spec.ts`); need the database running |
| `pnpm test:endpoints` | Only `test/all-endpoints.e2e-spec.ts`: the endpoints of the first release, end to end (the newer ones have their own files in `test/`). Needs the database (after `pnpm migration:run`) and Mailpit |
| `pnpm test:concurrency` | Only the load test: 50 parallel requests for the last seat (the 50-driver dispatch race is `test/dispatch-concurrency-50.e2e-spec.ts`, run with `pnpm test:e2e`) |

The unit tests cover the guards (including the `x-user-id` fallback), the error filter and its PostgreSQL map, register and login, user management, driver verification and fare rules. `test/all-endpoints.e2e-spec.ts` logs in with real tokens and creates its own accounts; only the seed admin must exist. The dispatch, payments and concurrency tests send `x-user-id`; each of those files switches `ALLOW_X_USER_ID` on for itself, so they also pass where it is `false` (as in CI). The end-to-end tests add rows to the database on every run; [doc/API-TESTING.md](doc/API-TESTING.md) shows how to run them on a throwaway database.

## Troubleshooting

| You see | Fix |
|---|---|
| `[EnvValidationError] … DB_USER is required` | Your `.env` is older than `.env.example`. Copy it again, or add the missing lines |
| `Configuration key "JWT_ACCESS_SECRET" does not exist`, or `JwtStrategy requires a secret or key` | Set `JWT_ACCESS_SECRET` in `.env` to a non-empty value (step 3) |
| `EADDRINUSE` or another app answers on port 3000 | Something else uses the port. Set `PORT=3100` in `.env`, or stop the other app (`lsof -i :3000` shows it) |
| `ECONNREFUSED 127.0.0.1:5433` | The database isn't running. `docker compose up -d`, then wait for `(healthy)` |
| Errors about missing columns after a new `DB_IMAGE` | The old data volume is still there: `docker compose down -v`, then `docker compose up -d` |
| 401 `Missing or invalid access token` in Swagger | Click **Authorize** and paste a fresh token. Tokens expire after 15 minutes and don't survive a change of `JWT_ACCESS_SECRET` |
| 401 when sending `x-user-id` | Set `ALLOW_X_USER_ID=true` in `.env` and restart, and don't send an `Authorization` header with it |
| 500 with `requestId` | Find the request with `GET /request-logs?requestId=` and its first 8 characters. The stack trace is in the API's terminal output, under the same `requestId` |
| `The request_logs table is missing: run pnpm migration:run`, or login fails with a missing-column error | The migrations have not run on this database: run `pnpm migration:run` with the database up |

## Status and known issues

Checked on 23 December 2026 against `siam001/bhorsha-db:2.0.0` plus `pnpm migration:run`: `pnpm test` passes (1310 unit tests) and so does `pnpm test:e2e` (159 end-to-end tests, 87 of them in `pnpm test:endpoints`).

| Area | Status |
|---|---|
| Admin | Working. Sign-up with a texted code, refresh tokens, login and code limits, one device per driver, the emergency contact |
| Driver | Working. Invites quote the same shared fare as a rider's own request (`fare_rules.share_discount_bps`) |
| Rider | Working. An SOS goes to ops live, the safety inbox by email and the emergency contact by SMS (locally the email and the SMS land in Mailpit) |
| Support | Working. Swagger shows their request bodies and filters. A case shows what happened in the app (`GET /cases/:id/logs`) |

`test/rider-lifecycle.e2e-spec.ts` was removed (S2): it was written for the v1 API (a ride without coordinates, responses without the envelope, user 1 as a rider), so its 14 tests failed even though the endpoints work. `test/all-endpoints.e2e-spec.ts` covers the same endpoints for the current API.

Built from the old "not built yet" list:

- TypeORM migrations: `src/database/data-source.ts` and `pnpm migration:run` (Siam).
- The request ID and request logging (Roshni, R1): `LoggerMiddleware` gives every request its ID and logs one line per request. `RequestLogMiddleware` (Siam) saves the same request, under the same ID, in `request_logs`.
- The audit interceptor (Roshni, R2): every POST, PUT, PATCH and DELETE marked `@Audit()` writes a row to `audit_logs`; cases, strikes and appeals write their own rows with the before and after values.

**In this repo: the cancellation fee (S13, README §11).** A rider who cancels pays the driver a fee, unless the cancel is free:

- no driver has accepted yet: always free;
- within 2 minutes of the driver accepting (`CANCEL_FREE_WINDOW_SECONDS`; a rider who joins an accepted shared ride gets their own 2 minutes from joining);
- the driver's pickup ETA grew by 5 minutes or more (`CANCEL_ETA_GROWTH_SECONDS`). At accept the API stores the straight-line ETA from the driver's last location at `PICKUP_ETA_SPEED_KMH` (`ride_passengers.accepted_eta_seconds`); at cancel it recomputes it from the driver's latest location. With no stored ETA or no location, the rule can't be shown and the fee applies.

Each seat pays its own fee, so on a shared ride only the rider who cancels is charged. The fee is posted in the cancel's transaction (`cancel-fee:<seat id>`, `cancellationFee()` in `postings.ts`). A seat paid by bKash pays it from the held fare and the rest is refunded; a cash seat (or what the payment doesn't hold) becomes the rider's unpaid dues, collected with their next cash fare. The seat keeps the fee, the part taken from the payment and, when free, the reason (`cancel_fee_paisa`, `cancel_fee_from_held_paisa`, `cancel_fee_waived_reason`). `GET /rides/:id/cancel-fee` answers the same question without cancelling.

When a driver cancels after accepting, the rider pays nothing and the ride gets `cancelled_by_driver_id`: a metric, not a strike. With dispatch on, the ride goes back to the search with priority (see [Dispatch](#dispatch-siam-srcmodulesdispatch)); with `DISPATCH_ENABLED=false` it ends CANCELLED. A no-show fee is not built.

**In this repo: driver documents (Roshni, R6, FR-DR-1).** A driver uploads the licence and NID, and the registration, fitness certificate and tax token of each vehicle (`driver_documents`, migration `1796630014000-DriverDocuments`). The API reads the first bytes of the file to tell JPEG, PNG and PDF apart and refuses anything else; the Content-Type the app sends is not trusted. The Admin approves each paper or rejects it with a note the driver sees. A new upload replaces the driver's PENDING copy (`SUPERSEDED`), while an APPROVED copy stays valid until its replacement is approved, so a driver is never left without an approved licence while a new photo waits. The files are kept in the row (`bytea`, 2 MB at most) and are sent only to their driver and to staff, with `Cache-Control: private, no-store`; moving them to private object storage with signed links (README §17) is still to do. Verifying a driver (`PATCH /drivers/:id/verify`) does not check the documents yet: the Admin looks at `GET /drivers/:id/documents` first.

**In this repo: heading home (Roshni, R8, FR-DR-4).** A driver going home names the place (`POST /drivers/me/heading-home`). Until the use ends, dispatch offers them only rides that take them there, and with `DISPATCH_ENABLED=false` the open-ride list shows only those. A ride fits when its drop-off is within 1 km of home, or when it brings the driver at least 1 km closer and at least half of the trip is progress towards home (`headsHome()` in `fleet/heading-home.ts`; straight lines, like the rest of matching). A driver gets 2 uses a Dhaka day (`heading_home_sessions.service_day`, migration `1796630015000-HeadingHome`); a use ends when the driver turns it off or goes offline, or by itself after 2 hours, so a forgotten filter can't keep a driver idle. Dispatch reads the open use in the same query as the other driver checks (`ELIGIBLE_SQL`), with the real clock like the offers.

**In this repo: share a solo ride (Roshni, R9, FR-SH-4).** On a running solo CAR or CNG ride the driver can ask the rider to open it for sharing (`share_prompts`, migration `1796630016000-SharePrompts`). The API asks only when the shared fare (`priceTrip(..., true)`, the same fare a join request is quoted) is lower than the rider's locked fare, and only once per ride (`uq_share_prompts_ride`), so a rider who said no is not asked again. The rider has 60 s: no answer is a no, shown as `EXPIRED`, and nothing counts against the rider. A yes runs one transaction that locks the ride, then the prompt, and calls `RidesService.openForSharing()`: the ride gets `is_shared = true` with the vehicle's other seats free for joins, and the seat's `locked_fare_paisa` drops to the shared fare (the snapshot keeps `soloFarePaisa` and `sharePromptId`). A bKash payment made at the solo fare is not touched at once: the drop-off settles the lower fare and refunds the rest (`OVERPAID`).

**In this repo: women-only sharing (Roshni, R16, FR-SH-9).** The spec puts this in Phase 2, "after a policy review", so it ships switched off (`WOMEN_ONLY_SHARING_ENABLED=false`): the team turns it on once the review is done. When on, a rider may say she is a woman (`PUT /users/me/gender`, self-declared, optional, never shown to anyone) and book a shared ride with `women_only: true`. The database keeps the rule (migration `1796630023000-WomenOnlySharing`): a women-only ride never gets a seat for anyone else, whatever the path (a join request, an invite, the matcher or a direct insert); a ride turns women-only only when every rider on it is a woman; and a woman on a women-only ride cannot change her answer until her seat closes. On top, the app answers clearly: the booking is 403 for anyone but a woman and 400 for a solo ride; a join request or an invite to a women-only ride is 403 for anyone else; `GET /route-offers/nearby` lists women-only rides to women only. The matcher (R10) offers a women-only booking only rides with women only on them (the ride becomes women-only when she joins), and never offers anyone else a women-only ride. A woman without the preference may still share any ride. Open for the policy review: self-declaration can be abused (verifying it, for example from the NID, is the review's call), and the driver's gender is not part of it.

**In this repo: SOS by SMS (Roshni, R15, FR-TR-5).** Every SOS is now kept in `sos_events` (migration `1796630022000-SosEvents`), with the driver and the vehicle of that moment (`1796630024000-SosDriver`), and staff read them with `GET /sos`. Ops sees it at once (`sos:alert` in the ops room), the safety inbox still gets the email, and the sender's emergency contact gets an SMS: who needs help, a live-tracking link and "call 999". The link (`GET /track/:token`, no login) opens a small page that updates by itself (`safety/tracking-page.ts`; an app that asks for JSON gets JSON). It says whether the person is in the car, still waiting for it or off the ride, and shows the driver's live position while they are on the ride, where the SOS was sent, the vehicle and its registration (after a driver's cancel, those of the moment of the SOS): first names only, never a phone number. It loads nothing from other sites, and no log keeps the token. The token is 32 random bytes; only its SHA-256 is stored, so the table cannot open anyone's page, and the link stops working after 2 hours (410). The answer to the SOS carries the link, how the SMS went (`SENT`, `FAILED` or `NO_CONTACT`) and a `tel:999` shortcut for the app's call button. It is a 503 only when neither the email nor the SMS got through. SMS still goes through the console provider (the API log and Mailpit): a real gateway needs an account. In production that provider reaches nobody, so there the SOS says `FAILED` for the SMS and is a 503 when the email fails too.

**In this repo: ride chat with masked contact (Roshni, R14, FR-TR-4, ADR-012).** Each seat has its own thread between its rider and whoever drives the ride now (`ride_messages`, migration `1796630021000-RideMessages`), so co-riders on a shared ride never read each other's messages. Anything that looks like a phone number (8 or more digits, Western or Bangla, however spaced) or an email address becomes `[number hidden]` / `[email hidden]` before the message is stored (`trips/chat-text.ts`): the raw contact is never kept, so no fare is haggled outside the app. Messages are append-only. Both sides write while the ride is under way and the seat is live; afterwards the thread is read-only, and Support / Admin can read it for a complaint. Sending is a REST call; the other side gets `chat:message` in their own socket room (`rider:{id}`, which riders now join on connect, or `driver:{id}`), never in the ride's room.

**In this repo: breakdown handover (Roshni, R13, FR-HO-1..5).** A driver whose vehicle breaks down mid-trip reports it (`trips/handover.service.ts`): the ride goes to `AWAITING_HANDOVER` and `ride_legs` (migration `1796630020000-RideLegs`) records the first driver's leg up to the breakdown point. The drivers told are the ones dispatch would offer a ride at that point (`DispatchService.findCandidatesNear`: verified, online, free, in good standing, below the dues limit), keeping only those with a seat for every passenger of the ride (a smaller vehicle shrinks the ride's free seats). Taking over locks the ride row, then the driver row; the ride's own database guards and `uq_rides_one_active_per_driver` make sure exactly one driver wins and none holds two trips. Every passenger moves with the ride at their locked fare, and at drop-off each fare is split between the drivers by the metres each drove that passenger (straight lines, like the pickup ETA). If nobody takes over within 10 minutes, a job (`HANDOVER_TIMEOUT_ENABLED`) ends the ride as `HANDOVER_FAILED`: a passenger on board is dropped at the breakdown and pays only the share of the trip they rode (their full fare stays in `pricing_snapshot.handoverFailed`), and a passenger still waiting is cancelled without a fee. The database keeps every fare above zero, so a breakdown right at the pickup charges Tk 0.01. A leg is written once and ended at most once: the `ride_legs_guard` trigger refuses any other change and every delete.

**In this repo: complaint evidence and the evidence pack (Roshni, R12, FR-TS-1/2).** The reporter of a support case, or Support / Admin, attach photos and documents to it while it is open (`case_evidence`, migration `1796630019000-CaseEvidence`). Files follow the same rules as driver papers (`common/files/stored-file.ts`: JPEG, PNG or PDF judged by content, 2 MB, a safe file name) and live in Postgres until object storage exists. Evidence is append-only (the `forbid_update_delete` trigger that guards `audit_logs`) and keeps each file's SHA-256. An officer exports the case as one PDF (`trust/evidence-pack.ts`, pdfkit): the case and its parties, the ride with each passenger's pickup, drop-off and fare, strikes from the case, its audit history, and every file with its hash, pictures drawn in. Each export is written to `audit_logs` with the PDF's own SHA-256 before the file is sent. The built-in PDF fonts have Latin letters only, so Bangla text prints as `?` in the pack (it stays readable in the case itself); a Unicode font file would fix that.

**In this repo: flood reports (Roshni, R11, FR-FL-1/3).** Riders and drivers report deep water where they are (`flood_reports`, migration `1796630018000-FloodReports`) and confirm or deny it (`flood_votes`). The README §15 rule, decided in `flood/flood-report.ts`:

- a report is confirmed by 3 distinct people net of denials, the reporter counting as the first, or at once when the reporter is trusted: a driver with no active strike and 100 or more completed trips (worked out when they report);
- votes are taken once per person, only from within 500 m of the water (the position the phone sends), only in the report's first 60 minutes, and not on one's own report;
- a report lasts 3 hours and an Admin can remove a false one with a reason; both are checked in the query, so nothing has to run on a timer;
- a second report within 100 m of a live one is refused, to gather votes on one report.

`ReportedFloodHazardSource.confirmedHazards()` turns each confirmed, live report into a bike ban at its point, so a BIKE quote or booking whose route passes within the 50 m corridor is refused with the reporter's note (or the coordinates) as the place. A denial that drops a report below 3 lifts the ban.

**In this repo: automatic matching (Roshni, R10, FR-SH-2).** A Share booking first tries to join a ride already under way (README §12 "Matching"), with straight-line travel times at `PICKUP_ETA_SPEED_KMH` until a road-routing matrix exists. A job (`SharedMatchingService`, every 2 s, `SHARED_MATCHING_ENABLED`) takes each waiting Share booking of the last 15 minutes and scores:

- running shared rides of the same vehicle type with enough free seats whose driver is online and within 2 km of the pickup. Their stops (pickups still to make, then drop-offs) are put in nearest-first order, since no stop order is stored yet;
- open route offers of the same type that pass within 500 m of both the pickup and the drop-off, in that order, and end at the offer's destination.

The new pickup and drop-off are tried at every place in the plan (pickup first, the other stops keep their order). A place is refused when the pickup is more than 10 minutes away, or anyone, the new rider included, would arrive later than min(10 min, 40% of their solo trip time) allows. The least added time wins, then the better rated driver (`matching.ts`). The winner's driver gets an ordinary join request with the fare the rider booked and 12 s to answer (FR-SH-5), plus what both sides are shown (`join_requests.match_info`: added minutes, pickup and arrival ETA, co-riders; migration `1796630017000-SharedMatching`). If the driver accepts, the seat transaction moves the rider and cancels the booking (`JOINED_ANOTHER_RIDE`). Meanwhile dispatch keeps searching, so when nothing fits or the driver says no, the booking becomes a new shared ride (step 5). A driver is asked once per booking (`booking_ride_id`); a rider who cancelled the booking or got a driver meanwhile is never seated by an old request, and a rider's own join request replaces the matcher's.

Logins and phone codes are limited per phone and per network ([limits](#limits-on-logins-and-codes-readme-18)). Not built yet: a general rate limit in front of the API. The request log saves at most 120 requests a minute from users who aren't logged in, but nothing else slows a flood of requests.

## Team workflow

- Each member works on their own branch: `SiamHossain`, `SumaiyaAkterRoshni`, `Md_Numman`, `feature/anyka-support`.
- Before you start, bring your branch up to date with `main` (`git merge main`), so conflicts stay small.
- Merge into `main` through a pull request that another member approved (§21).
- Don't revert a merged pull request and then keep building on top of it: a later merge then silently deletes the files the revert removed.
- Never commit `.env` or a real secret. `.env.example` holds only shared local values.
