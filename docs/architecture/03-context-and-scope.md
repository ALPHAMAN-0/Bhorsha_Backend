# 3. Context and scope

## Business context

Bhorsha's backend serves four kinds of user. Each one calls the same API with a Bearer token.

| Actor | Does in the API |
|---|---|
| Rider | Registers, logs in, asks for a quote, books a ride, asks to join a shared ride, rates, sends SOS, opens support cases |
| Driver | Registers with a licence number, waits for verification, manages vehicles, goes online, posts location, accepts requests, invites riders, publishes route offers, runs pickups and drop-offs |
| Admin | Creates staff accounts, verifies drivers, edits fare rules, deactivates users, reads all rides |
| Support officer | Works the case queue, issues and revokes strikes, decides appeals, reads the audit log |

The safety operations inbox is not a user of the API. It receives SOS emails from the backend.

## Technical context

```mermaid
flowchart LR
    rider["Rider client"]
    driver["Driver client"]
    staff["Admin or support client"]
    swagger["Swagger UI and Postman"]
    api["Bhorsha API<br/>NestJS, prefix api/v1"]
    pg[("PostgreSQL 16<br/>schema from Docker image")]
    smtp["SMTP server<br/>Mailpit locally"]
    inbox["Safety operations inbox"]

    rider -->|"HTTPS JSON with Bearer token"| api
    driver -->|"HTTPS JSON with Bearer token"| api
    staff -->|"HTTPS JSON with Bearer token"| api
    swagger -->|"HTTP for demos and tests"| api
    api -->|"TypeORM and raw SQL over TCP"| pg
    api -->|"plain SMTP from the built-in client"| smtp
    smtp --> inbox
```

| Interface | Details | Source |
|---|---|---|
| REST API | JSON, prefix api/v1, port from `PORT` (default 3000) | `bhorsha/src/main.ts`, `bhorsha/src/app.setup.ts` |
| Swagger UI | /api/docs, raw OpenAPI document at /api/docs-json | `bhorsha/src/main.ts` |
| PostgreSQL | Host, port, user, password, database and SSL from `DB_*` variables | `bhorsha/src/app.module.ts` |
| SMTP | Host and port from `MAIL_HOST` and `MAIL_PORT`, sender from `MAIL_FROM` | `bhorsha/src/modules/notify/notify.service.ts` |

The API makes no outgoing HTTP calls to other web services. Its only outgoing connections are to PostgreSQL and SMTP. CORS is not enabled, so a browser front end on another origin cannot call the API directly (`bhorsha/doc/DEPLOY.md`).

## Scope

In scope, as the code shows: accounts and roles, fleet, fare rules and quotes, booking, the ride state machine, route offers, invites, join requests with the seat transaction, ratings, SOS by email, support cases, strikes, appeals and the audit log.

Out of scope for this repository, as the README states (root README section 26): the Next.js apps, Socket.IO, push notifications, bKash and Nagad payments, Barikoi and OSRM routing, H3 surge, flood reports, evidence PDFs, nightly reconciliation, AWS and Terraform.

Partly built and not wired into the app: the ledger and payments module. See [05-building-block-view.md](05-building-block-view.md).
