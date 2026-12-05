# 9. Architecture decisions

The decision records for this repository are in [../adr/](../adr/README.md). They use the Nygard format from adr.github.io. Each one states the context, the decision and its consequences.

| ADR | Title | Status | Date |
|-----|-------|--------|------|
| [0001](../adr/0001-record-architecture-decisions.md) | Record architecture decisions | accepted | 2026-12-05 |
| [0002](../adr/0002-nestjs-modular-monolith.md) | NestJS modular monolith | accepted | unknown |
| [0003](../adr/0003-postgresql-typeorm-schema-from-image.md) | PostgreSQL with TypeORM, schema from the database image | accepted | unknown |
| [0004](../adr/0004-row-locks-for-seat-and-ride-accept.md) | Row locks and version checks for contested rows | accepted | unknown |
| [0005](../adr/0005-jwt-bearer-auth-with-global-guards.md) | JWT bearer authentication with global guards | accepted | unknown |
| [0006](../adr/0006-money-in-integer-paisa.md) | Money as integer paisa, fare locked at booking | accepted | unknown |

The dates are `unknown` because the repository does not record when each decision was made. The ADRs were reconstructed from the code on 2026-12-05.

## Decisions in the product README

The root [README.md](../../README.md) section 5 lists 27 product-level decisions, numbered ADR-001 to ADR-027. They are design records for the full product, written before the course release. They are not in `docs/adr/`. Several are not built in this repository, for example ADR-005 (Redis for live location) and ADR-019 (sockets). The table in this file uses a different numbering scheme (four digits), so the two lists do not clash.

Where an ADR here refines one of those product decisions, the ADR says so. Example: ADR-0003 follows the design choice of PostgreSQL for money and seats (product ADR-002).
