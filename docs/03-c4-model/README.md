# C4 model: architecture diagrams

The [C4 model](https://c4model.com) shows the architecture as a set of maps at different zoom levels, like the zoom levels of a map. This folder holds the diagrams. The arc42 pages link here instead of copying them.

| Level | Page | Shows | Audience |
|---|---|---|---|
| 1 | [01-system-context.md](01-system-context.md) | The backend as one box, its users, the two apps they use and the external systems it talks to | Everyone |
| 2 | [02-container.md](02-container.md) | The runnable parts (API server, database, optional Redis, driver app) and how they talk | Technical people |
| 3 | [03-component.md](03-component.md) | The modules inside the API server | Developers |
| 4 | [04-code.md](04-code.md) | The core domain entities and their relations | Developers |
| + | [05-deployment.md](05-deployment.md) | Where the parts run: local Docker, Render and Neon | Developers, operators |

## Legend

```mermaid
flowchart LR
    p(["<b>Person</b><br/>[Person]"])
    s["<b>Software system</b><br/>[Software System]<br/>this one"]
    c["<b>Container</b><br/>[Container]"]
    k["<b>Component</b><br/>[Component]"]
    x["<b>External system</b><br/>[External System]"]
    d[("<b>Data store</b><br/>[Container]")]
    classDef c4person fill:#08427b,stroke:#052e56,color:#ffffff
    classDef c4system fill:#1168bd,stroke:#0b4884,color:#ffffff
    classDef c4container fill:#438dd5,stroke:#2e6295,color:#ffffff
    classDef c4component fill:#85bbf0,stroke:#5d82a8,color:#000000
    classDef c4external fill:#999999,stroke:#6b6b6b,color:#ffffff
    class p c4person
    class s c4system
    class c,d c4container
    class k c4component
    class x c4external
```

Colours: dark blue is a person, mid blue is a software system of this repository, light blue is a container, pale blue is a component, grey is an external system.

## Notation rules

1. Every element shows its name, its type in brackets, its technology (containers and components) and a one-line responsibility.
2. Every arrow has a label (a verb phrase) and the protocol or technology.
3. Every diagram has a heading that gives its level and scope.
4. A diagram has at most about 15 to 20 elements. Larger areas are split.
5. Names are the same on every page, in arc42, in the ADRs and in the RTM. The names list below is the only source for them.
6. Only what the code or configuration shows is drawn. Anything reconstructed is marked `(inferred)`.

## Names list

| Name | Kind | Meaning |
|---|---|---|
| Rider | Person | Books rides and asks to join shared rides. Role `RIDER` |
| Driver | Person | Drives a verified vehicle. Role `DRIVER` |
| Admin | Person | Verifies drivers, edits fare rules, creates staff accounts, refunds payments. Role `ADMIN` |
| Support officer | Person | Works cases, strikes and appeals, and follows SOS alerts. Role `SUPPORT` |
| Bhorsha Backend API | Software system | The NestJS API in `bhorsha/`, with its data stores |
| Driver app | Software system with one container | The driver's screens in `driver-app/`: a static web page without a server of its own |
| API Server | Container | The one NestJS process that serves `api/v1` and Swagger |
| PostgreSQL database | Container | The data store. Local Docker image or Neon in the hosted demo |
| Redis | Container | Optional. Live positions, socket tickets and socket events, for more than one API process |
| Web app | External system | The rider pages and the ops console, with its own server. In the separate repository `Bhorsha_Frontend` |
| Client applications | Collective name | The Web app, the Driver app, and tools such as Swagger or Postman |
| Email service | External system | Sends the emails. Mailpit locally, Resend in the hosted demo |
| Payment provider | External system | bKash. In a demo a fake provider inside the API Server takes its place |
| Safety operations inbox | External system | Mailbox that receives SOS emails. Its address is set in code and is not written here |
| Common, Identity, Fleet, Pricing, Flood, Dispatch, Trips, Sharing, Ledger, Realtime, Safety, Notify, Trust, Audit | Component | The NestJS modules and shared code, listed in [03-component.md](03-component.md) |

**Evidence:** `bhorsha/src/app.module.ts`, `bhorsha/src/main.ts`, `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/src/modules/realtime/realtime.module.ts`, `bhorsha/src/modules/ledger/providers/`, `bhorsha/.env.example`, `driver-app/README.md`, `bhorsha/docker-compose.yml`, `render.yaml`
