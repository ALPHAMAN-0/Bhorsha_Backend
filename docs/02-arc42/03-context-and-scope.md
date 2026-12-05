# 3. Context and scope

This section says who calls the backend, through which interfaces, and what lies inside and outside the system.

## Business context

The backend serves four kinds of user. Each one calls the same API with a Bearer token.

| Actor | Sends to the API | Gets back |
|---|---|---|
| Rider | Registration, login, quote requests, bookings, join requests, ratings, SOS, support cases | Fares, seats, ride status, the pickup PIN for its own seat, case and rating results |
| Driver | Registration with a licence number, vehicles, online status, location, accept, arrive, pickup, drop-off, invites, route offers | Verification status, open ride requests within 3 km, ride and seat details |
| Admin | Staff accounts, driver verification, user edits and deactivation, fare rule changes | User lists, verification results, fare rules, all rides |
| Support officer | Case decisions, strikes, appeal decisions, audit log queries | Case queue, strike and appeal records, audit entries |

The safety operations inbox is not a user of the API. It receives SOS emails that the backend sends.

## Technical context

The interfaces are summarised in [C4 Level 1: System Context](../03-c4-model/01-system-context.md) and [C4 Level 2: Container](../03-c4-model/02-container.md).

| Interface | Protocol and format | Channel and configuration |
|---|---|---|
| REST API | HTTP, JSON, prefix `api/v1` | Port from `PORT` (default 3000). `bhorsha/src/main.ts`, `bhorsha/src/app.setup.ts` |
| Swagger UI | HTTP | `/api/docs`, with the raw OpenAPI document at `/api/docs-json`. `bhorsha/src/main.ts` |
| PostgreSQL | SQL over TCP, through TypeORM and raw SQL | Host, port, user, password, database and SSL from `DB_*` variables. `bhorsha/src/app.module.ts` |
| SMTP | SMTP, plain, no TLS | Host and port from `MAIL_HOST` and `MAIL_PORT`, sender from `MAIL_FROM`. `bhorsha/src/modules/notify/notify.service.ts` |

The API makes no outgoing HTTP calls to other web services. Its only outgoing connections are to PostgreSQL and SMTP. CORS is not enabled, so a browser front end on another origin cannot call the API directly (`bhorsha/doc/DEPLOY.md`).

## Scope

**In scope, as the code shows:** accounts and roles, fleet, fare rules and quotes, booking, the ride state machine, route offers, invites, join requests with the seat transaction, ratings, SOS by email, support cases, strikes, appeals and the audit log.

**Out of scope for this repository, as the root README states (section 26):** the Next.js apps, Socket.IO, push notifications, bKash and Nagad payments, Barikoi and OSRM routing, H3 surge, flood reports, evidence PDFs, nightly reconciliation, AWS and Terraform.

**Partly built and not wired into the app:** the ledger and payments module. See [section 5](05-building-block-view.md).

**Evidence:** `bhorsha/src/main.ts`, `bhorsha/src/app.setup.ts`, `bhorsha/src/app.module.ts`, `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/doc/DEPLOY.md`, root `README.md` (section 26)
