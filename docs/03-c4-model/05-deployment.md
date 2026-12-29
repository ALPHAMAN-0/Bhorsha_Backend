# C4 Deployment view: local Docker and the free hosted demo

This supplementary diagram shows where the containers run. It has two settings: a developer machine with Docker, and the free hosted demo on Render with a Neon database. The diagram comes from `bhorsha/docker-compose.yml` and `render.yaml`. The repository has no Dockerfile. CI tests the code (`.github/workflows/ci.yml`) but does not deploy it.

```mermaid
flowchart TB
    user["<b>Client applications</b><br/>[Several systems]<br/>The Web app, the Driver app and other HTTP clients"]
    resend["<b>Email service</b><br/>[External System]<br/>Resend"]

    subgraph local ["Developer machine [Deployment node: laptop]"]
        dappLocal["<b>Driver app</b><br/>[Container: Next.js]<br/>Runs on the host with pnpm dev, port 3003"]
        apiLocal["<b>API Server</b><br/>[Container: NestJS]<br/>Runs on the host with pnpm start:dev"]
        subgraph compose ["docker compose [Deployment node: Docker]"]
            dbLocal[("<b>PostgreSQL database</b><br/>[Container: PostgreSQL 16]<br/>Base tables and demo data from the pinned image")]
            mailpit["<b>Mailpit</b><br/>[Container: SMTP catcher]<br/>Stands in for the Email service. Web UI on port 8025"]
        end
    end

    subgraph render ["Render [Deployment node: free web service, Singapore]"]
        apiHost["<b>API Server</b><br/>[Container: NestJS on Node.js 22]<br/>Runs the open migrations, then the compiled app. Health check on the api/v1 root"]
    end

    subgraph neon ["Neon [Deployment node: managed PostgreSQL]"]
        dbHost[("<b>PostgreSQL database</b><br/>[Container: PostgreSQL]<br/>Hosted demo data. SSL required")]
    end

    dappLocal -->|"Calls the API<br/>[HTTP, Socket.IO]"| apiLocal
    apiLocal -->|"Reads and writes using DB_HOST and DB_PORT<br/>[SQL over TCP]"| dbLocal
    apiLocal -->|"Sends all mail using MAIL_HOST and MAIL_PORT<br/>[SMTP]"| mailpit
    user -->|"Calls the API<br/>[HTTPS, Socket.IO]"| apiHost
    apiHost -->|"Connects using DB_SSL true<br/>[TLS]"| dbHost
    apiHost -->|"Sends all mail using RESEND_API_KEY<br/>[HTTPS]"| resend

    classDef c4external fill:#999999,stroke:#6b6b6b,color:#ffffff
    classDef c4container fill:#438dd5,stroke:#2e6295,color:#ffffff
    class user,resend c4external
    class dappLocal,apiLocal,dbLocal,mailpit,apiHost,dbHost c4container
    style local fill:none,stroke:#444444
    style compose fill:none,stroke:#444444
    style render fill:none,stroke:#444444
    style neon fill:none,stroke:#444444
```

## Notes

- Locally, the database port on the host comes from `DB_PORT` (compose default 5433). Mailpit listens on SMTP port 1025 and its web UI is on 8025.
- Locally, a developer runs `pnpm migration:run` after the database starts. On Render the start command does it.
- On Render the emails go through Resend (`MAIL_PROVIDER=resend`), because the free plan blocks the SMTP ports. On 29 December 2026 there was no key for it yet, so no email left the hosted API. The text of an SMS goes only to the log ([R21](../02-arc42/11-risks-and-technical-debt.md)).
- The free service on Render sleeps after 15 minutes without requests, and then no timed job runs ([R24](../02-arc42/11-risks-and-technical-debt.md)).
- The demo uses the fake payment provider, so no Payment provider is drawn. Redis is not drawn either: the compose file does not start one, and `REDIS_URL` is optional.
- The driver app is a folder of static files after `pnpm build`, and any static web host can serve it. The web app and the newest driver app are hosted on Vercel from the repository Bhorsha_Frontend. This repository has no deployment file for either.
- The Render service is defined in `render.yaml` at the repository root. Its root directory is `bhorsha`, its plan is free and its region is Singapore.
- The database is a separate Neon project in the same region. Its connection values are set in the Render settings, not in the repository.

**Evidence:** `bhorsha/docker-compose.yml`, `render.yaml`, `.github/workflows/ci.yml`, `bhorsha/doc/DEPLOY.md`, `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/src/main.ts`, `driver-app/package.json`
