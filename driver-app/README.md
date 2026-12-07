# Bhorsha Driver App

The driver's screens for Bhorsha (README §10, FR-DR). A Next.js app built as a
static export (ADR-003), so the same `out/` folder can later be wrapped with
Capacitor for Android (ADR-004).

What a driver can do:

| Screen | What happens | API |
|---|---|---|
| Log in | Phone + password. Riders and staff are turned away. | `POST /auth/login` |
| Status | Go online / offline. Unverified drivers see why they can't. | `GET /drivers/me`, `PATCH /drivers/me/status` |
| Location | While online, the phone's GPS is sent every 10 s. On a laptop, type a demo location. | `PUT /drivers/me/location` |
| Ride requests | Requests near the driver, refreshed every 5 s, with **Accept**. | `GET /rides/open`, `POST /rides/:id/accept` |
| Active ride | **I've arrived**, pickup with the rider's 4-digit PIN, **Drop off**, **No-show** after a 5-minute countdown, **Cancel ride** before anyone is on board, map links for each stop. | `GET /rides/my`, `POST /rides/:id/arrive`, `…/passengers/:pid/pickup`, `…/dropoff`, `…/no-show`, `POST /rides/:id/cancel` |

If the driver's location stops for 2 minutes, the API sets them offline
(`DRIVER_OFFLINE_AFTER_SECONDS`); the status card shows it on the next refresh.

## Run it

The API must be running first, with this app's address in `CORS_ORIGINS`
(the API's `.env`; `http://localhost:3003` is the default).

```bash
cd driver-app
pnpm install
cp .env.example .env.local     # NEXT_PUBLIC_API_URL = the API's /api/v1 address
pnpm dev                       # http://localhost:3003
```

Demo driver (seed data): Karim, `+8801911000005`, password `Bhorsha@123`.
Go online, open **No GPS? Use a demo location** and use the rider's pickup
area (for example `23.7806`, `90.4070`), then book a ride as a rider.

## Check it

```bash
pnpm typecheck
pnpm lint
pnpm test      # unit tests for the API client, ride rules and login storage
pnpm build     # static site in out/
```

## Layout

```
src/
  app/            pages: / (driver home) and /login
  components/     StatusCard, OpenRequests, ActiveRide
  hooks/          useInterval, useHeartbeat (location every 10 s)
  lib/            api.ts (every API call), rides.ts (ride rules), session.ts, types.ts
```

## Not in this version

- Capacitor Android build and background location (needs the live-tracking
  socket, S9).
- A live map inside the app; for now each stop opens in OpenStreetMap.
- Document upload (R6), home destination (R8) and earnings screens: they wait
  for their API tasks.
- The token is kept in `sessionStorage`; the Capacitor build should move it to
  the phone's secure storage.
