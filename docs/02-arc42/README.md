# arc42: architecture of the Bhorsha backend

The backend is a NestJS 12 API in `bhorsha/`, on PostgreSQL 16, for the CSC4161 course release of the product design (Architecture v3.1, root [README.md](../../README.md)) and the product features that the team added to it. It is a modular monolith: one process serves the REST API under the prefix `api/v1`, sends live events over Socket.IO and runs the timed jobs. Each domain area is a NestJS module that owns its tables. The contested operations (taking the last seat, accepting a ride request, recording a payment) run in database transactions with row locks. Rules about fares, seats, money and roles are enforced in code and, for the most important ones, in the database.

The sections follow the [arc42](https://arc42.org) template, one file per section. The diagrams are in [03-c4-model](../03-c4-model/README.md). The decisions are in [04-adr](../04-adr/README.md). The requirements are in [05-rtm](../05-rtm/README.md).

| § | Section | Summary for this project |
|---|---------|--------------------------|
| 1 | [Introduction and goals](01-introduction-and-goals.md) | Purpose, the key features in the code, four quality goals, stakeholders by role |
| 2 | [Architecture constraints](02-architecture-constraints.md) | Runtime, framework and database versions, hosting limits, and the coding conventions |
| 3 | [Context and scope](03-context-and-scope.md) | The four roles, the client apps, the interfaces, what is in and out of scope |
| 4 | [Solution strategy](04-solution-strategy.md) | The main technology choices, how each quality goal is met, what is simpler than the target design |
| 5 | [Building block view](05-building-block-view.md) | The NestJS modules, their responsibilities and source paths |
| 6 | [Runtime view](06-runtime-view.md) | Sequence diagrams: authenticated request, driver accept, seat transaction, SOS, dispatch offers, payment and drop-off |
| 7 | [Deployment view](07-deployment-view.md) | Local Docker setup, CI, the free Render and Neon demo, environment variable names |
| 8 | [Crosscutting concepts](08-crosscutting-concepts.md) | Authentication and sessions, limits, validation, errors, responses, transactions, money, live events, timed jobs, audit and logs, tests |
| 9 | [Architecture decisions](09-architecture-decisions.md) | Index of the eleven ADRs |
| 10 | [Quality requirements](10-quality-requirements.md) | Quality tree and the quality scenarios with their evidence |
| 11 | [Risks and technical debt](11-risks-and-technical-debt.md) | Risks seen in the code, configuration and docs, with mitigations |
| 12 | [Glossary](12-glossary.md) | Domain and technical terms, in alphabetical order |

## Quick tour

For a ten-minute overview, read §1 (what the system is for), §3 (who calls it), §4 (the strategy) and §5 (the modules). Then open the [C4 Level 2 container view](../03-c4-model/02-container.md).

**Evidence:** `bhorsha/src/app.module.ts`, `bhorsha/src/main.ts`, `bhorsha/README.md`, `render.yaml`, `.github/workflows/ci.yml`
