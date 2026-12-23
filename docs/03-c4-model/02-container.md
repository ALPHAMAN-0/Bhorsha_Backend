# C4 Level 2: Container, Bhorsha Backend API

This diagram zooms into the backend box. It has two runnable containers, the API server and the PostgreSQL database, and an optional third one, Redis. The driver app is a container of its own next to the API. The diagram is for technical readers.

```mermaid
flowchart TB
    rider(["<b>Rider</b><br/>[Person]"])
    admin(["<b>Admin</b><br/>[Person]"])
    support(["<b>Support officer</b><br/>[Person]"])
    driver(["<b>Driver</b><br/>[Person]"])
    web["<b>Web app</b><br/>[External System]<br/>Rider pages and the ops console"]
    dapp["<b>Driver app</b><br/>[Container: Next.js 16 static export, React 19]<br/>The driver's screens. Runs in the browser, has no server"]
    mail["<b>Email service</b><br/>[External System]<br/>Mailpit locally, Resend in the hosted demo"]
    pay["<b>Payment provider</b><br/>[External System]<br/>bKash checkout"]

    subgraph boundary ["Bhorsha Backend API [Software System]"]
        api["<b>API Server</b><br/>[Container: NestJS 12 on Express, Node.js]<br/>Serves api/v1, Swagger and Socket.IO. Checks tokens and roles, applies the ride rules, runs the timed jobs"]
        db[("<b>PostgreSQL database</b><br/>[Container: PostgreSQL 16]<br/>Users, sessions, vehicles, rides, seats, offers, ledger, payments, cases, logs")]
        redis[("<b>Redis</b><br/>[Container: Redis, optional]<br/>Live positions, socket tickets, socket events")]
    end

    rider -->|"Uses<br/>[HTTPS]"| web
    admin -->|"Uses<br/>[HTTPS]"| web
    support -->|"Uses<br/>[HTTPS]"| web
    driver -->|"Uses<br/>[HTTPS]"| dapp
    web -->|"Calls api/v1 with JSON and a Bearer token, gets live events<br/>[HTTPS, Socket.IO]"| api
    dapp -->|"Calls api/v1 with JSON and a Bearer token, listens on /driver<br/>[HTTPS, Socket.IO]"| api
    api -->|"Reads and writes rows, with transactions and row locks<br/>[SQL over TCP, TypeORM and raw SQL]"| db
    api -->|"Shares positions, tickets and events, if REDIS_URL is set<br/>[Redis protocol]"| redis
    api -->|"Sends emails<br/>[SMTP or HTTPS]"| mail
    api -->|"Creates, completes, checks and refunds payments<br/>[HTTPS]"| pay

    classDef c4person fill:#08427b,stroke:#052e56,color:#ffffff
    classDef c4container fill:#438dd5,stroke:#2e6295,color:#ffffff
    classDef c4external fill:#999999,stroke:#6b6b6b,color:#ffffff
    class rider,driver,admin,support c4person
    class api,db,redis,dapp c4container
    class web,mail,pay c4external
    style boundary fill:none,stroke:#444444,stroke-dasharray:5 5
    style redis stroke-dasharray:5 5
```

## Elements

| Element | Type | Technology | Responsibility |
|---------|------|------------|----------------|
| API Server | Container | NestJS 12 on the Express platform, TypeScript, Node.js 22 on Render | One process. Routes under `api/v1`, Socket.IO namespaces, global guards, validation, business rules, timed jobs, Swagger |
| PostgreSQL database | Container (data store) | PostgreSQL 16, through TypeORM and `pg` | Holds all rows. The base tables come from a pinned Docker image, and the migrations in `bhorsha/src/database/migrations/` add the rest |
| Redis | Container (data store, optional) | Redis, through `ioredis` | Holds live positions and socket tickets, and passes socket events between API processes. Without it they stay in the memory of one API Server |
| Driver app | Container | Next.js 16 static export, React 19, `socket.io-client`, in `driver-app/` | Shows the driver's screens and sends the location. Keeps its two tokens in `localStorage` and renews the login by itself |
| Web app | External system | A site with its own server | Separate repository `Bhorsha_Frontend`, described there |
| Email service | External system | SMTP with Mailpit locally, the HTTP API of Resend in the hosted demo | Accepts the emails |
| Payment provider | External system | bKash tokenized checkout | Collects and refunds money. A fake provider inside the API Server takes its place in demos |

## Relationships

| From | To | Description | Protocol / technology |
|------|----|-------------|-----------------------|
| Web app | API Server | Its server calls the routes with a Bearer token. Its pages open a socket with a one-time ticket | HTTPS and JSON, Socket.IO |
| Driver app | API Server | Calls the routes with a Bearer token and opens a socket on `/driver`. It also asks again every few seconds, so it works without the socket | HTTPS and JSON, Socket.IO |
| API Server | PostgreSQL database | Reads and writes. Contested writes run in a transaction with `SELECT ... FOR UPDATE` | SQL over TCP (`DB_*` variables) |
| API Server | Redis | Writes and searches live positions, stores tickets, passes events on | Redis protocol (`REDIS_URL`) |
| API Server | Email service | Sends SOS alerts, receipts and account emails. Gives up after 10 seconds. An SOS answers 503 only if neither its email nor its SMS was sent | SMTP (`MAIL_HOST`, `MAIL_PORT`) or HTTPS (`RESEND_API_KEY`) |
| API Server | Payment provider | Creates, completes, checks and refunds payments, never inside a database transaction | HTTPS (`BKASH_*` variables) |

Only the API server writes rows. The app does not change the schema (`synchronize` is off). The migrations do that before the start.

**Evidence:** `bhorsha/src/main.ts`, `bhorsha/src/app.module.ts`, `bhorsha/src/app.setup.ts`, `bhorsha/src/modules/realtime/`, `bhorsha/src/modules/ledger/providers/`, `driver-app/package.json`, `driver-app/src/lib/session.ts`, `driver-app/src/lib/socket.ts`, `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/docker-compose.yml`, `bhorsha/package.json`, `render.yaml`
