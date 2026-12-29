# Bhorsha Driver App

The driver's screens for Bhorsha (README §10, FR-DR). A Next.js app built as a
static export (ADR-003), so the same `out/` folder can later be wrapped with
Capacitor for Android (ADR-004).

The API decides everything: who may go online, who may join, what a ride costs.
The app asks, shows the answer, and says a refusal in plain words
(`lib/messages.ts` rewords the technical ones).

## Screens

Five tabs at the bottom. **SOS** is on every page, and a new ride or a rider
who wants to join comes up on any page, with the seconds left to answer.

| Screen | What a driver does there | API |
|---|---|---|
| `/login` `/signup` `/reset` | Log in. Sign up, or set a new password, with a code sent by text. Riders and staff are turned away. | `POST /auth/login`, `/auth/otp`, `/auth/register`, `/auth/password/reset` |
| **Drive** `/` | A map with the driver on it, today's cash and what is owed. Go online or offline. The location goes out every 10 s, and every 4 s on a ride. | `PATCH /drivers/me/status`, `PUT /drivers/me/location` |
| ↳ ride offer | Fare, trip, time to the pickup, rough destination, 12 s to **Accept** or **Decline**. With dispatch off in the API, a list of the open rides nearby instead. | `GET /rides/open`, `POST /rides/:id/accept`, `POST /dispatch/offers/:id/decline` |
| ↳ on a ride | **I have arrived**, pick up with the rider's 4-digit PIN, drop off, no-show after 5 minutes, cancel before anyone is on board, a chat with each rider, map links. | `GET /rides/my`, `POST /rides/:id/arrive`, `…/passengers/:pid/pickup`, `…/dropoff`, `…/no-show`, `/rides/:id/cancel`, `/rides/:id/chat` |
| ↳ after a drop-off | The cash to take, change that could not be given, stars for the rider. | `POST …/passengers/:pid/change`, `POST /ratings` |
| ↳ breakdown | **My vehicle broke down** asks drivers nearby and shows who took over. They see the riders who are stuck and can take them on. | `POST /rides/:id/breakdown`, `GET /rides/:id/handover`, `GET /handovers/open`, `POST /rides/:id/handover/accept` |
| ↳ going home | Only rides towards home, for 2 hours, twice a day. | `/drivers/me/heading-home` |
| **Share** `/share` | Offer empty seats on a route, or stop the offer. On a ride: ask a rider who is alone to share (60 s to answer), invite a rider who waits nearby. | `/route-offers`, `/rides/:id/share-prompt`, `/rides/:id/invites`, `/join-requests` |
| **Floods** `/flood` | Floods within 5 km: report one, confirm or deny others. | `/flood-reports` |
| **Earnings** `/earnings` | Cash taken, commission, what is owed, and paying it by bKash. The checkout comes back to `/payments/return`. | `GET /drivers/me/earnings`, `POST /drivers/me/dues/settle`, `/payments` |
| **Account** `/account` | Emergency contact, log out, and the pages below. | `/users/me/emergency-contact`, `POST /auth/logout` |
| ↳ `/papers` | What is needed, sent, approved or rejected (and why). Photos are made smaller before they are sent. | `/drivers/me/documents` |
| ↳ `/vehicles` | Add, change the plate, remove. | `/vehicles` |
| ↳ `/trips` | Past rides, and rating a rider later. | `GET /rides/my` |
| ↳ `/strikes` | Strikes, an appeal and what came of it, and suspensions. | `GET /strikes/my`, `POST /strikes/:id/appeals`, `GET /users/me/suspensions` |

If the location stops for 2 minutes, the API sets the driver offline
(`DRIVER_OFFLINE_AFTER_SECONDS`), and the app says so.

## Run it

The API must be running first. Its `.env` needs this app's address in two
places; `bhorsha/.env.example` has both:

```bash
CORS_ORIGINS=http://localhost:3001,http://localhost:3003
DRIVER_PAYMENT_RETURN_URL=http://localhost:3003/payments/return
```

```bash
cd driver-app
pnpm install
cp .env.example .env.local     # NEXT_PUBLIC_API_URL = the API's /api/v1 address
pnpm dev                       # http://localhost:3003
```

Demo driver (seed data): Karim, `+8801911000005`, password `Bhorsha@123`.
Go online, open **No GPS?** and choose a place near the rider's pickup, then
book a ride there as a rider.

Locally no text is really sent and no money moves: the codes are in the API's
log (`SMS_PROVIDER=console`), and the test checkout pays as soon as it opens
(`PAYMENT_PROVIDER=fake`).

## Check it

```bash
pnpm typecheck
pnpm lint
pnpm test      # unit tests for the logic in lib/
pnpm build     # static site in out/
```

## How it stays up to date

The API is the truth. The `/driver` socket only says that something changed, or
brings an offer or a message sooner; the app also asks the API at a steady
pace, so it works without the socket too, a few seconds later.

| Asked again every | With the socket | Without it |
|---|---|---|
| The driver and the ride | 15 s | 5 s |
| Ride offers, or the open list | 4 s | 3 s |
| Chats | 20 s | 5 s |
| Riders who want to join, while someone may ask (else 10 s) | 6 s | 3 s |

`DriverProvider` keeps all this going on every page, so the location, offers
and messages do not stop when the driver looks at their earnings.

**The login.** An access token lasts 15 minutes. When the API refuses it, the
app swaps its refresh token for a new pair and sends the call once more, with
the same `Idempotency-Key`. A refresh token works once, so all calls and all
open tabs share one refresh. An account has one login: logging in on another
phone ends this one, and the login page says why.

**Sending twice.** Every call that changes something carries an
`Idempotency-Key`. When an answer gets lost, trying again uses the same key, so
a ride is not accepted twice and dues are not paid twice.

## Layout

```
src/
  app/(auth)/     /login, /signup, /reset
  app/(driver)/   every page that needs a login; layout.tsx holds the provider and the tabs
  components/     one file for each page or card; DriverProvider, Shell (top bar, tabs, notices),
                  AskSheet (offers and join requests), ui (small shared parts)
  hooks/          the heartbeat, offers, join requests, chats, the socket, and small helpers
  lib/            no React: api.ts (every API call), refresh.ts, socket.ts, keyring.ts
                  (Idempotency-Key), rides.ts, offers.ts, sharing.ts, money.ts, types.ts …
```

## Limits that come from the API

- With dispatch on (the default) the API lists only the driver's own offers, so
  there are no waiting riders to invite.
- The jam protection paid for a slow trip comes only with the answer to the
  drop-off. If that answer is lost, the app reads the cash to take from the ride,
  and the jam protection shows only on the earnings page.
- Most refusals have no code of their own, so the rewording and the links next to
  them (**See why**, **Pay what you owe**) match the API's English text. If that
  text changes, the driver sees the API's sentence as it is.

## Not in this version

- The Android build with Capacitor, and with it: location and offers while the
  phone is locked, push messages, and the login in the phone's secure storage
  (now `localStorage`). Until then the page must stay open.
- The route on the map: it shows the driver and the next stop, and the way there
  opens in OpenStreetMap. The map uses OpenStreetMap's own free tiles, which are for
  light use only: a real launch needs a paid map or our own tile server.
- Address search: places come from a list of known areas in Dhaka, or a typed
  latitude and longitude.
- Bangla: the app is in English only.
