# 9. Architecture decisions

This section lists the architecture decision records for the backend. Each record gives its context, its decision, the options that were considered and its consequences. The records are in [../04-adr/](../04-adr/README.md), in MADR 4.0 format.

| ADR | Title | Status | Date |
|-----|-------|--------|------|
| [0001](../04-adr/0001-use-markdown-architectural-decision-records.md) | Use Markdown Architectural Decision Records | accepted | 2026-12-05 |
| [0002](../04-adr/0002-nestjs-modular-monolith.md) | NestJS modular monolith | accepted | 2026-11-06 |
| [0003](../04-adr/0003-postgresql-typeorm-schema-from-image.md) | PostgreSQL with TypeORM, schema from the database image | accepted | 2026-11-11 |
| [0004](../04-adr/0004-row-locks-for-seat-and-ride-accept.md) | Row locks and version checks for contested rows | accepted | 2026-11-12 |
| [0005](../04-adr/0005-jwt-bearer-auth-with-global-guards.md) | JWT bearer authentication with global guards | accepted | 2026-11-18 |
| [0006](../04-adr/0006-money-in-integer-paisa.md) | Money as integer paisa, fare locked at booking | accepted | 2026-11-12 |
| [0007](../04-adr/0007-one-response-envelope-and-error-shape.md) | One response envelope and one error shape | accepted | 2026-11-13 |

The dates of ADR-0002 to ADR-0007 are the earliest git evidence for each decision. They were reconstructed from the code, so the dates are not the dates the decisions were discussed.

## Decisions in the product README

The root [README.md](../../README.md), section 5, lists 27 product-level decisions, numbered ADR-001 to ADR-027. They are design records for the whole product, written before the course release. Several are not built in this repository, for example ADR-005 (Redis for live location) and ADR-019 (sockets). They use a different numbering, so the two lists do not clash. Where an ADR here refines a product decision, the ADR says so. For example, [ADR-0003](../04-adr/0003-postgresql-typeorm-schema-from-image.md) follows the product choice of PostgreSQL for money and seats.

**Evidence:** `docs/04-adr/README.md`, `docs/04-adr/0001-use-markdown-architectural-decision-records.md` to `docs/04-adr/0007-one-response-envelope-and-error-shape.md`, root `README.md` (section 5)
