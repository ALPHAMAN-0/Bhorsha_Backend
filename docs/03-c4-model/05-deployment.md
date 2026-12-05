# C4 Deployment view: local Docker and the free hosted demo

This supplementary diagram shows where the containers run. It has two settings: a developer machine with Docker, and the free hosted demo on Render with a Neon database. The diagram comes from `bhorsha/docker-compose.yml` and `render.yaml`. The repository has no Dockerfile and no CI workflow for deploying the API.

```mermaid
flowchart TB
    user(["<b>Client applications</b><br/>[External System]<br/>Browser or other HTTP client"])

    subgraph local ["Developer machine [Deployment node: laptop]"]
        apiLocal["<b>API Server</b><br/>[Container: NestJS]<br/>Runs on the host with pnpm start:dev"]
        subgraph compose ["docker compose [Deployment node: Docker]"]
            dbLocal[("<b>PostgreSQL database</b><br/>[Container: PostgreSQL 16]<br/>Schema and demo data from the pinned image")]
            mailpit["<b>Mailpit</b><br/>[Container: SMTP catcher]<br/>Stands in for the SMTP mail server. Web UI on port 8025"]
        end
    end

    subgraph render ["Render [Deployment node: free web service, Singapore]"]
        apiHost["<b>API Server</b><br/>[Container: NestJS on Node.js 22]<br/>Runs the compiled app. Health check on the api/v1 root"]
    end

    subgraph neon ["Neon [Deployment node: managed PostgreSQL]"]
        dbHost[("<b>PostgreSQL database</b><br/>[Container: PostgreSQL]<br/>Hosted demo data. SSL required")]
    end

    apiLocal -->|"Reads and writes using DB_HOST and DB_PORT<br/>[SQL over TCP]"| dbLocal
    apiLocal -->|"Sends SOS mail using MAIL_HOST and MAIL_PORT<br/>[SMTP]"| mailpit
    user -->|"Calls the API<br/>[HTTPS]"| apiHost
    apiHost -->|"Connects using DB_SSL true<br/>[TLS]"| dbHost

    classDef c4external fill:#999999,stroke:#6b6b6b,color:#ffffff
    classDef c4container fill:#438dd5,stroke:#2e6295,color:#ffffff
    class user c4external
    class apiLocal,dbLocal,mailpit,apiHost,dbHost c4container
    style local fill:none,stroke:#444444
    style compose fill:none,stroke:#444444
    style render fill:none,stroke:#444444
    style neon fill:none,stroke:#444444
```

## Notes

- Locally, the database port on the host comes from `DB_PORT` (compose default 5433). Mailpit listens on SMTP port 1025 and its web UI is on 8025.
- On Render the SOS email cannot be sent, because the demo has no SMTP server. A ride SOS then returns 503 (inferred from `bhorsha/doc/DEPLOY.md` and the code path in `bhorsha/src/modules/safety/safety.service.ts`).
- The Render service is defined in `render.yaml` at the repository root. Its root directory is `bhorsha`, its plan is free and its region is Singapore.
- The database is a separate Neon project in the same region. Its connection values are set in the Render settings, not in the repository.

**Evidence:** `bhorsha/docker-compose.yml`, `render.yaml`, `bhorsha/doc/DEPLOY.md`, `bhorsha/src/modules/safety/safety.service.ts`, `bhorsha/src/main.ts`
