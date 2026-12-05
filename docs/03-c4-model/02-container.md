# C4 Level 2: Container, Bhorsha Backend API

This diagram zooms into the backend box. It has two runnable containers: the API server and the PostgreSQL database. It is for technical readers.

```mermaid
flowchart TB
    rider(["<b>Rider</b><br/>[Person]"])
    driver(["<b>Driver</b><br/>[Person]"])
    admin(["<b>Admin</b><br/>[Person]"])
    support(["<b>Support officer</b><br/>[Person]"])
    clients["<b>Client applications</b><br/>[External System]<br/>Calls the API"]
    smtp["<b>SMTP mail server</b><br/>[External System]<br/>Accepts SOS emails"]

    subgraph boundary ["Bhorsha Backend API [Software System]"]
        api["<b>API Server</b><br/>[Container: NestJS 12 on Express, Node.js]<br/>Serves api/v1 and Swagger at /api/docs. Checks tokens and roles, applies the ride rules"]
        db[("<b>PostgreSQL database</b><br/>[Container: PostgreSQL 16]<br/>Users, vehicles, rides, seats, fare rules, cases, strikes, audit log")]
    end

    rider -->|"Uses<br/>[HTTPS]"| clients
    driver -->|"Uses<br/>[HTTPS]"| clients
    admin -->|"Uses<br/>[HTTPS]"| clients
    support -->|"Uses<br/>[HTTPS]"| clients
    clients -->|"Calls api/v1 with JSON and a Bearer token<br/>[HTTPS]"| api
    api -->|"Reads and writes rows, with transactions and row locks<br/>[SQL over TCP, TypeORM and raw SQL]"| db
    api -->|"Sends one email per SOS<br/>[SMTP]"| smtp

    classDef c4person fill:#08427b,stroke:#052e56,color:#ffffff
    classDef c4container fill:#438dd5,stroke:#2e6295,color:#ffffff
    classDef c4external fill:#999999,stroke:#6b6b6b,color:#ffffff
    class rider,driver,admin,support c4person
    class api,db c4container
    class clients,smtp c4external
    style boundary fill:none,stroke:#444444,stroke-dasharray:5 5
```

## Elements

| Element | Type | Technology | Responsibility |
|---------|------|------------|----------------|
| API Server | Container | NestJS 12 on the Express platform, TypeScript, Node.js 22 on Render | One process. Routes under `api/v1`, global guards, validation, business rules, Swagger |
| PostgreSQL database | Container (data store) | PostgreSQL 16, through TypeORM and `pg` | Holds all rows. Schema comes from a pinned Docker image locally and from Neon in the hosted demo |
| Client applications | External system | HTTP client | Not in this repository |
| SMTP mail server | External system | SMTP. Mailpit locally | Accepts SOS email |

## Relationships

| From | To | Description | Protocol / technology |
|------|----|-------------|-----------------------|
| Client applications | API Server | Calls the routes with a Bearer token | HTTPS, JSON |
| API Server | PostgreSQL database | Reads and writes. Contested writes run in a transaction with `SELECT ... FOR UPDATE` | SQL over TCP (`DB_*` variables) |
| API Server | SMTP mail server | Sends one SOS email. Times out after 3 seconds and returns 503 | SMTP (`MAIL_HOST`, `MAIL_PORT`) |

The API server is the only writer to the database. The schema is not changed by the app (`synchronize` is off).

**Evidence:** `bhorsha/src/main.ts`, `bhorsha/src/app.module.ts`, `bhorsha/src/app.setup.ts`, `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/docker-compose.yml`, `bhorsha/package.json`, `render.yaml`
