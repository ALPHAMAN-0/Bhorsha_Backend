# C4 Level 1: System Context, Bhorsha Backend API

This diagram shows the backend as one box, the four kinds of user who call it through a client, and the mail systems it sends SOS emails to. It is for everyone who reads the project.

```mermaid
flowchart TB
    rider(["<b>Rider</b><br/>[Person]<br/>Books rides, asks to join shared rides, rates trips, sends SOS"])
    driver(["<b>Driver</b><br/>[Person]<br/>Goes online, accepts and runs rides, invites riders"])
    admin(["<b>Admin</b><br/>[Person]<br/>Verifies drivers, sets fare rules, creates staff accounts"])
    support(["<b>Support officer</b><br/>[Person]<br/>Handles cases, strikes, appeals and the audit log"])
    clients["<b>Client applications</b><br/>[External System]<br/>Web, mobile or Swagger clients (not in this repository)"]
    api["<b>Bhorsha Backend API</b><br/>[Software System]<br/>Ride-hailing and ride-sharing rules for Dhaka"]
    smtp["<b>SMTP mail server</b><br/>[External System]<br/>Accepts outgoing mail"]
    inbox["<b>Safety operations inbox</b><br/>[External System]<br/>Receives SOS emails"]

    rider -->|"Uses<br/>[HTTPS]"| clients
    driver -->|"Uses<br/>[HTTPS]"| clients
    admin -->|"Uses<br/>[HTTPS]"| clients
    support -->|"Uses<br/>[HTTPS]"| clients
    clients -->|"Calls the api/v1 routes with JSON and a Bearer token<br/>[HTTPS]"| api
    api -->|"Sends one email per SOS<br/>[SMTP, plain, no TLS]"| smtp
    smtp -->|"Delivers the SOS email<br/>[SMTP]"| inbox

    classDef c4person fill:#08427b,stroke:#052e56,color:#ffffff
    classDef c4system fill:#1168bd,stroke:#0b4884,color:#ffffff
    classDef c4external fill:#999999,stroke:#6b6b6b,color:#ffffff
    class rider,driver,admin,support c4person
    class api c4system
    class clients,smtp,inbox c4external
```

## Elements

| Element | Type | Technology | Responsibility |
|---------|------|------------|----------------|
| Rider | Person | Role `RIDER` | Uses the rider routes |
| Driver | Person | Role `DRIVER` | Uses the driver routes, after verification |
| Admin | Person | Role `ADMIN` | Uses the admin routes (users, driver verification, fare rules) |
| Support officer | Person | Role `SUPPORT` (admins pass the same staff checks) | Uses the case, strike, appeal and audit routes |
| Client applications | External system | Any HTTP client. Swagger UI is served by the API itself | Build the screens. Not part of this repository |
| Bhorsha Backend API | Software system | NestJS 12 | Enforces accounts, roles, fares, seats, ride states, cases and the audit log |
| SMTP mail server | External system | Plain SMTP. Mailpit in local development | Accepts SOS emails |
| Safety operations inbox | External system | Mailbox | Receives SOS emails. The address is in code |

## Relationships

| From | To | Description | Protocol / technology |
|------|----|-------------|-----------------------|
| Rider, Driver, Admin, Support officer | Client applications | Use the product through a client | HTTPS |
| Client applications | Bhorsha Backend API | Call the `api/v1` routes with a Bearer token | HTTPS, JSON |
| Bhorsha Backend API | SMTP mail server | Sends one email for each SOS. No retry | SMTP |
| SMTP mail server | Safety operations inbox | Delivers the SOS email | SMTP |

The API makes no other outgoing calls. CORS is not enabled, so a browser client on another origin cannot call the API directly (inferred from `bhorsha/doc/DEPLOY.md`, which says so; no CORS setup is in `bhorsha/src/`).

**Evidence:** `bhorsha/src/main.ts`, `bhorsha/src/app.setup.ts`, `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/src/modules/safety/safety.service.ts`, `bhorsha/doc/DEPLOY.md`
