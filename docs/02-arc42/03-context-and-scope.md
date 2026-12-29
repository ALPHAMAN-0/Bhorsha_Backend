# 3. Context and scope

This section says who calls the backend, through which interfaces, and what lies inside and outside the system.

## Business context

The backend serves four kinds of user. Riders and staff use the web app, drivers use the driver app, and support officers can also use the support app. An API client such as Postman works too. All of them call the same API, and every protected call carries a Bearer token.

| Actor | Sends to the API | Gets back |
|---|---|---|
| Rider | Registration with a one-time code, login, quote requests, bookings, payments, join requests, chat messages, ratings, SOS, flood reports, support cases | Fares, seats, ride status, the driver's live position, the pickup PIN for its own seat, receipts, case and rating results |
| Driver | Registration with a licence number, papers, vehicles, online status, location, accept, arrive, pickup, drop-off, breakdown, invites, route offers, payment of dues | Verification status, ride offers, ride and seat details, earnings and dues |
| Admin | Staff accounts, driver verification, user edits and deactivation, fare rule changes, zone rules, refunds | User lists, verification results, fare rules, all rides, the live map, ledger accounts and payment differences |
| Support officer | Case decisions, strikes, appeal decisions, zone rules, refunds, audit log queries | Case queue, strike and appeal records, SOS alerts, the live map, dispatch offers, audit entries, request logs |

Two parties are not users of the API. The safety operations inbox receives SOS emails that the backend sends. The emergency contact of a user gets an SMS after an SOS, with a link that needs no login. No SMS gateway is connected yet ([R21](11-risks-and-technical-debt.md)).

## Technical context

The interfaces are summarised in [C4 Level 1: System Context](../03-c4-model/01-system-context.md) and [C4 Level 2: Container](../03-c4-model/02-container.md).

| Interface | Protocol and format | Channel and configuration |
|---|---|---|
| REST API | HTTP, JSON, prefix `api/v1` | Port from `PORT` (default 3000). `bhorsha/src/main.ts`, `bhorsha/src/app.setup.ts` |
| Live events | Socket.IO, namespaces `/driver`, `/rider` and `/ops` | Same port as the REST API. The handshake needs an access token or a one-time ticket. Commands stay on REST. `bhorsha/src/modules/realtime/realtime.gateways.ts` |
| Swagger UI | HTTP | `/api/docs`, with the raw OpenAPI document at `/api/docs-json`. `bhorsha/src/main.ts` |
| PostgreSQL | SQL over TCP, through TypeORM and raw SQL | Host, port, user, password, database and SSL from `DB_*` variables. `bhorsha/src/app.module.ts` |
| Redis (optional) | Redis protocol, TLS in production | `REDIS_URL`. Holds live positions and socket tickets, and passes socket events between API processes. `bhorsha/src/modules/realtime/realtime.module.ts` |
| Email | SMTP without TLS, or the HTTP API of Resend | `MAIL_PROVIDER` picks one. `MAIL_HOST` and `MAIL_PORT`, or `RESEND_API_KEY`. The sender is `MAIL_FROM`. `bhorsha/src/modules/notify/notify.service.ts` |
| Payment provider | bKash tokenized checkout over HTTPS, or a fake provider inside the API | `PAYMENT_PROVIDER` picks one. The `BKASH_*` variables hold the account. `bhorsha/src/modules/ledger/providers/` |
| SMS | An interface with one provider, `console`. It writes the text to the log and sends nothing | `SMS_PROVIDER`. `bhorsha/src/modules/notify/sms.provider.ts` |

A browser on another origin can call the API only when its origin is in `CORS_ORIGINS` (`bhorsha/src/config/cors.ts`). The driver app has no server: its pages call the API straight from the browser. The web app and the support app each have their own server. This server keeps the tokens in httpOnly cookies and calls the API for the browser, which opens only the live connection itself. With the shared `WEB_GATEWAY_SECRET` this server may name the visitor's address in a header, so that limits and logs count the visitor and not the server (`bhorsha/src/common/middleware/web-gateway.ts`). The API calls no map, route or traffic service.

## Scope

**In scope, as the code shows:** accounts, sessions and roles, fleet and driver papers, fare rules and quotes, booking, dispatch offers, the ride state machine, breakdown handover, chat, route offers, invites, automatic matching, join requests with the seat transaction, payments and the ledger, flood reports and zone rules, ratings, SOS, support cases with evidence, strikes, suspensions, appeals, the live map for staff, the audit log and the request log. The driver app in `driver-app/` is also in this repository.

**Out of scope for this repository:** the web app and the support app (a separate repository), an Android build of the driver app, push notifications, Nagad payments, Barikoi and OSRM routing, H3 surge, AWS and Terraform.

The course release in section 26 of the root README is smaller. It leaves out the driver app, sockets, bKash, flood reports, evidence PDFs and the nightly reconciliation, which the code has.

**Evidence:** `bhorsha/src/main.ts`, `bhorsha/src/app.setup.ts`, `bhorsha/src/app.module.ts`, `bhorsha/src/modules/realtime/realtime.gateways.ts`, `bhorsha/src/modules/ledger/providers/`, `bhorsha/src/modules/notify/notify.service.ts`, `driver-app/README.md`, `bhorsha/doc/DEPLOY.md`, root `README.md` (section 26)
