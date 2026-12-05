# C4 model: architecture diagrams

The [C4 model](https://c4model.com) shows the architecture as a set of maps at different zoom levels, like the zoom levels of a map. This folder holds the diagrams. The arc42 pages link here instead of copying them.

| Level | Page | Shows | Audience |
|---|---|---|---|
| 1 | [01-system-context.md](01-system-context.md) | The backend as one box, its users and the external systems it talks to | Everyone |
| 2 | [02-container.md](02-container.md) | The runnable parts (API server, database) and how they talk | Technical people |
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

Colours: dark blue is a person, mid blue is the software system, light blue is a container, pale blue is a component, grey is an external system.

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
| Admin | Person | Verifies drivers, edits fare rules, creates staff accounts. Role `ADMIN` |
| Support officer | Person | Works cases, strikes and appeals. Role `SUPPORT` |
| Bhorsha Backend API | Software system | This repository: the NestJS API in `bhorsha/` |
| API Server | Container | The one NestJS process that serves `api/v1` and Swagger |
| PostgreSQL database | Container | The data store. Local Docker image or Neon in the hosted demo |
| Client applications | External system | Web, mobile or Swagger clients. Not in this repository (inferred from the product design) |
| SMTP mail server | External system | Receives SOS email. Mailpit locally |
| Safety operations inbox | External system | Mailbox that receives SOS emails. Its address is set in code and is not written here |
| Common, Identity, Fleet, Pricing, Trips, Sharing, Safety, Notify, Trust, Audit | Component | The NestJS modules and shared code, listed in [03-component.md](03-component.md) |
| Ledger (planned) | Component | Payments module. Not imported by the app |

**Evidence:** `bhorsha/src/app.module.ts`, `bhorsha/src/main.ts`, `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/docker-compose.yml`, `render.yaml`
