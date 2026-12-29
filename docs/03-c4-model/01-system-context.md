# C4 Level 1: System Context, Bhorsha Backend API

This diagram shows the backend as one box, the four kinds of user, the three apps through which they call it, and the email and payment systems that it calls. It is for everyone who reads the project.

```mermaid
flowchart TB
    rider(["<b>Rider</b><br/>[Person]<br/>Books and pays rides, joins shared rides, rates trips, sends SOS"])
    admin(["<b>Admin</b><br/>[Person]<br/>Verifies drivers, sets fare rules, creates staff accounts, refunds"])
    support(["<b>Support officer</b><br/>[Person]<br/>Handles cases, strikes, appeals, SOS alerts and the audit log"])
    driver(["<b>Driver</b><br/>[Person]<br/>Goes online, answers offers, runs rides, invites riders"])
    web["<b>Web app</b><br/>[External System]<br/>Rider pages and the ops console, with its own server"]
    dapp["<b>Driver app</b><br/>[Software System]<br/>The driver's screens, a static web page"]
    sapp["<b>Support app</b><br/>[External System]<br/>The support pages on a site of their own, with its own server"]
    api["<b>Bhorsha Backend API</b><br/>[Software System]<br/>Ride-hailing and ride-sharing rules for Dhaka"]
    pay["<b>Payment provider</b><br/>[External System]<br/>bKash checkout"]
    mail["<b>Email service</b><br/>[External System]<br/>Accepts outgoing mail"]
    inbox["<b>Safety operations inbox</b><br/>[External System]<br/>Receives SOS emails"]

    rider -->|"Uses<br/>[HTTPS]"| web
    admin -->|"Uses<br/>[HTTPS]"| web
    support -->|"Uses<br/>[HTTPS]"| web
    support -->|"Uses<br/>[HTTPS]"| sapp
    driver -->|"Uses<br/>[HTTPS]"| dapp
    web -->|"Calls the api/v1 routes, gets live events<br/>[HTTPS, WebSocket]"| api
    sapp -->|"Calls the api/v1 routes, gets live events<br/>[HTTPS, WebSocket]"| api
    dapp -->|"Calls the api/v1 routes, gets live events<br/>[HTTPS, WebSocket]"| api
    api -->|"Creates, completes, checks and refunds payments<br/>[HTTPS]"| pay
    api -->|"Sends SOS alerts, receipts and account emails<br/>[SMTP or HTTPS]"| mail
    mail -->|"Delivers the SOS email<br/>[SMTP]"| inbox

    classDef c4person fill:#08427b,stroke:#052e56,color:#ffffff
    classDef c4system fill:#1168bd,stroke:#0b4884,color:#ffffff
    classDef c4external fill:#999999,stroke:#6b6b6b,color:#ffffff
    class rider,driver,admin,support c4person
    class api,dapp c4system
    class web,sapp,pay,mail,inbox c4external
```

## Elements

| Element | Type | Technology | Responsibility |
|---------|------|------------|----------------|
| Rider | Person | Role `RIDER` | Uses the rider routes |
| Driver | Person | Role `DRIVER` | Uses the driver routes, after verification |
| Admin | Person | Role `ADMIN` | Uses the admin routes (users, driver verification, fare rules, refunds) |
| Support officer | Person | Role `SUPPORT` (admins pass the same staff checks) | Uses the case, strike, appeal, SOS, live map and audit routes |
| Web app | External system | A Next.js server in the separate repository `Bhorsha_Frontend` | Shows the rider pages and the ops console. Its server keeps the tokens and calls the API for the browser |
| Support app | External system | A second Next.js server in the repository `Bhorsha_Frontend`, folder `support-app` there | Shows the support pages: cases, strikes, appeals, SOS alerts and the audit log. The web app has these pages too |
| Driver app | Software system | Next.js, built as static files. Folder `driver-app/` | Shows the screens of the driver. The browser calls the API directly |
| Bhorsha Backend API | Software system | NestJS 12 | Enforces accounts, roles, fares, offers, seats, ride states, payments, cases and the audit log |
| Payment provider | External system | bKash tokenized checkout. A fake provider inside the API for demos | Collects a fare or a driver's dues on its own checkout page, and refunds them |
| Email service | External system | Plain SMTP (Mailpit) in local development, Resend in the hosted demo | Accepts the emails |
| Safety operations inbox | External system | Mailbox | Receives SOS emails. The address is in code |

## Relationships

| From | To | Description | Protocol / technology |
|------|----|-------------|-----------------------|
| Rider, Admin, Support officer | Web app | Use the product through the site | HTTPS |
| Support officer | Support app | Uses the support pages on their own site | HTTPS |
| Driver | Driver app | Uses the driver's screens | HTTPS |
| Web app, Support app | Bhorsha Backend API | Calls the `api/v1` routes with a Bearer token. The browser opens the live connection itself | HTTPS and JSON, Socket.IO |
| Driver app | Bhorsha Backend API | Calls the `api/v1` routes with a Bearer token and listens on the `/driver` namespace | HTTPS and JSON, Socket.IO |
| Bhorsha Backend API | Payment provider | Creates, completes, checks and refunds payments | HTTPS |
| Bhorsha Backend API | Email service | Sends SOS alerts, receipts, welcome and suspension emails. No retry | SMTP or HTTPS |
| Email service | Safety operations inbox | Delivers the SOS email | SMTP |

Tools such as Postman and the Swagger page call the same routes. The other pages use the name Client applications for all of these clients together. A browser on another origin can call the API only when its origin is in `CORS_ORIGINS`.

The map in the driver app loads its pictures from OpenStreetMap, straight from the browser (`driver-app/src/components/DriverMap.tsx`). The API has no part in this, so it is not drawn.

The API makes no other outgoing calls: it uses no map, traffic or SMS service. An SMS provider interface exists, but its only provider writes the text to the log. So the emergency contact of a user is not drawn (see [R21](../02-arc42/11-risks-and-technical-debt.md)).

**Evidence:** `bhorsha/src/main.ts`, `bhorsha/src/app.setup.ts`, `bhorsha/src/config/cors.ts`, `bhorsha/src/common/middleware/web-gateway.ts`, `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/src/modules/ledger/providers/bkash.provider.ts`, `bhorsha/src/modules/safety/safety.service.ts`, `driver-app/README.md`
