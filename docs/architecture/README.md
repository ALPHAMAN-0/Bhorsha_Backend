# Architecture (arc42)

This folder follows the [arc42](https://arc42.org) template, one file per section. It describes the Bhorsha backend in `bhorsha/`: a NestJS 12 API on PostgreSQL 16 for the CSC4161 course release of Architecture v3.1.

The backend is a modular monolith. One process serves the REST API under the prefix api/v1. Each domain area lives in its own NestJS module. Each module writes only its own database tables. The contested operations (taking the last seat, accepting a ride) run in database transactions with row locks. Rules about fares, seats and roles are enforced in code and, for the most important ones, in the database.

## Sections

1. [Introduction and goals](01-introduction-and-goals.md): purpose, key features, quality goals, stakeholders.
2. [Architecture constraints](02-architecture-constraints.md): technical, organisational and convention constraints.
3. [Context and scope](03-context-and-scope.md): business and technical context, context diagram.
4. [Solution strategy](04-solution-strategy.md): the main technology and structure choices.
5. [Building block view](05-building-block-view.md): modules, their responsibilities and source paths.
6. [Runtime view](06-runtime-view.md): important scenarios as sequence diagrams.
7. [Deployment view](07-deployment-view.md): local setup, Docker, Render and Neon, environment variable names.
8. [Crosscutting concepts](08-crosscutting-concepts.md): authentication, validation, errors, persistence, logging.
9. [Architecture decisions](09-architecture-decisions.md): index of all ADRs.
10. [Quality requirements](10-quality-requirements.md): quality tree and concrete scenarios.
11. [Risks and technical debt](11-risks-and-technical-debt.md): risks seen in the code, with mitigations.
12. [Glossary](12-glossary.md): domain and technical terms.

Decision records are in [../adr/README.md](../adr/README.md). Requirements are in [../requirements/traceability-matrix.md](../requirements/traceability-matrix.md).
