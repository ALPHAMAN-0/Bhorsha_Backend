# Bhorsha Backend: documentation

The Bhorsha backend is the NestJS 12 API in `bhorsha/`, on PostgreSQL 16. It serves the four roles of the Bhorsha ride-hailing and ride-sharing product for Dhaka (rider, driver, admin and support officer). This folder also covers the driver app in `driver-app/`. The product-wide design is in the root [README.md](../README.md).

## The five pillars

| # | Pillar | What it answers | Start here |
|---|--------|-----------------|------------|
| 1 | Docs as Code | How these docs are written, reviewed and kept current | [01-docs-as-code](01-docs-as-code/README.md) |
| 2 | arc42 | The whole architecture, in 12 standard sections | [02-arc42](02-arc42/README.md) |
| 3 | C4 model | Architecture diagrams: context, containers, components, code | [03-c4-model](03-c4-model/README.md) |
| 4 | ADR (MADR) | Why each significant technical decision was made | [04-adr](04-adr/README.md) |
| 5 | RTM | Requirement, design, code and test, and the gaps | [05-rtm](05-rtm/README.md) |

## Where to start

| You are | Read |
|---------|------|
| New to the project | [arc42 §1 Introduction](02-arc42/01-introduction-and-goals.md), then [C4 Level 1](03-c4-model/01-system-context.md) and [Level 2](03-c4-model/02-container.md) |
| About to change the code | [Docs as Code guide](01-docs-as-code/README.md) and the [ADR index](04-adr/README.md) |
| Reviewing or testing | [Traceability matrix](05-rtm/README.md) |
| Running or deploying it | [arc42 §7 Deployment view](02-arc42/07-deployment-view.md) and [C4 deployment view](03-c4-model/05-deployment.md) |

## Other documentation

The project's own documentation sits outside this folder. This folder links to it and does not copy it. No other files are in `docs/`.

- [bhorsha/README.md](../bhorsha/README.md): quick start, environment variables, endpoint tables and troubleshooting.
- [driver-app/README.md](../driver-app/README.md): the screens of the driver app, how to run it, and what it does not do.
- [bhorsha/doc/databaseSQL.md](../bhorsha/doc/databaseSQL.md): the base tables of the database image, with their constraints, triggers and transaction rules.
- [bhorsha/doc/DEPLOY.md](../bhorsha/doc/DEPLOY.md): free hosting on Render and Neon.
- [bhorsha/doc/API-TESTING.md](../bhorsha/doc/API-TESTING.md): how to run the endpoint tests.
- `bhorsha/doc/Bhorsha.drawio` and `bhorsha/doc/Untitled Diagram.drawio`: draw.io diagrams kept by the team.
- `bhorsha/doc/Photos/`: screenshots of the API and the database setup.

## Docs as code

These rules apply to every change in this repository. The full guide is in [01-docs-as-code](01-docs-as-code/README.md).

1. The docs live in the repository, next to the code they describe. They are Markdown files with Mermaid diagrams.
2. A change to behaviour, structure, configuration or an API route changes the matching doc in the same commit (or pull request) as the code change.
3. A new architectural decision gets a new ADR in `docs/04-adr/`. An accepted ADR is never rewritten. To change a decision, write a new ADR that supersedes it.
4. Every new requirement gets a row in the [RTM](05-rtm/README.md), with its design link, implementation path and test path.
5. Never write secrets, real credentials or personal data in the docs. Name environment variables, but do not copy their values.
6. Every file path written in backticks must exist in the repository.

## Status

| Generated | Commit | Scope |
|-----------|--------|-------|
| 2026-12-06 | `261e903` | Whole repository. Migrated from the 2026-12-05 layout (arc42, ADRs and RTM) to the five pillars |
| 2026-12-24 | `bca80c4` | All five pillars checked against the code again. Added: payments, dispatch, sockets, sessions, sharing, floods and safety; the driver app; ADR-0008 to ADR-0011; FR-28 to FR-64 and NFR-16 to NFR-21; risks R21 to R32 |
| 2026-12-24 | `cf01d74` | The page of the SOS tracking link, masked paths in the log, and a console text that no longer counts as sent: §6, §7, §8, §11 and FR-44. R19, R22 and R23 closed |
| 2026-12-29 | `c4308e6` | Hosting on Render and Neon, the image of the API, one compose file for everything, and a deployment only after all checks: §4, §7 and the C4 deployment page. The other pages were not checked again |
| 2026-12-30 | `b25fa62` | The support app is the third site that may call the API, compose builds the web app with its own Dockerfile, and the driver app has a map: §3, §7, C4 level 1 and the C4 deployment page. The other pages were not checked again |
