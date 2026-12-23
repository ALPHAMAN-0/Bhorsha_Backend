# 9. Architecture decisions

This section lists the architecture decision records for the backend. Each record gives its context, its decision, the options that were considered and its consequences. The records are in [../04-adr/](../04-adr/README.md), in MADR 4.0 format.

| ADR | Title | Status | Date |
|-----|-------|--------|------|
| [0001](../04-adr/0001-use-markdown-architectural-decision-records.md) | Use Markdown Architectural Decision Records | accepted | 2026-12-05 |
| [0002](../04-adr/0002-nestjs-modular-monolith.md) | NestJS modular monolith | accepted | 2026-11-06 |
| [0003](../04-adr/0003-postgresql-typeorm-schema-from-image.md) | PostgreSQL with TypeORM, schema from the database image | superseded by ADR-0008 | 2026-11-11 |
| [0004](../04-adr/0004-row-locks-for-seat-and-ride-accept.md) | Row locks and version checks for contested rows | accepted | 2026-11-12 |
| [0005](../04-adr/0005-jwt-bearer-auth-with-global-guards.md) | JWT bearer authentication with global guards | superseded by ADR-0009 | 2026-11-18 |
| [0006](../04-adr/0006-money-in-integer-paisa.md) | Money as integer paisa, fare locked at booking | accepted | 2026-11-12 |
| [0007](../04-adr/0007-one-response-envelope-and-error-shape.md) | One response envelope and one error shape | accepted | 2026-11-13 |
| [0008](../04-adr/0008-migrations-on-top-of-the-database-image.md) | Migrations on top of the database image | accepted | 2026-12-07 |
| [0009](../04-adr/0009-refresh-token-sessions.md) | Refresh-token sessions | accepted | 2026-12-07 |
| [0010](../04-adr/0010-double-entry-ledger-with-a-provider-interface.md) | Double-entry ledger with a provider interface | accepted | 2026-12-07 |
| [0011](../04-adr/0011-pushed-offers-over-sockets-with-optional-redis.md) | Pushed offers over sockets, with optional Redis | accepted | 2026-12-08 |

The dates of ADR-0002 to ADR-0007 are the earliest git evidence for each decision. ADR-0008 to ADR-0011 have the date of the first commit of each decision. All of them were reconstructed from the code, so the dates are not the dates the decisions were discussed. ADR-0011 changes one point of ADR-0004: drivers get offers instead of listing open requests. The row locks of ADR-0004 still hold, so it stays accepted.

## Decisions in the product README

The root [README.md](../../README.md), section 5, lists 27 product-level decisions, numbered ADR-001 to ADR-027. They are design records for the whole product, written before the course release. Several are not built in this repository, for example ADR-009 (H3 cells for surge), ADR-010 (ranking by road time) and ADR-020 (the outbox). ADR-005 (Redis for live location) is optional here, with `REDIS_URL`. They use a different numbering, so the two lists do not clash. Where an ADR here refines a product decision, the ADR says so. For example, [ADR-0003](../04-adr/0003-postgresql-typeorm-schema-from-image.md) follows the product choice of PostgreSQL for money and seats, and [ADR-0011](../04-adr/0011-pushed-offers-over-sockets-with-optional-redis.md) follows the product decisions on offers and sockets.

**Evidence:** `docs/04-adr/README.md`, `docs/04-adr/0001-use-markdown-architectural-decision-records.md` to `docs/04-adr/0011-pushed-offers-over-sockets-with-optional-redis.md`, root `README.md` (section 5)
