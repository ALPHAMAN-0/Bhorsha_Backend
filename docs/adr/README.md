# Architecture Decision Records

Each file records one architecture decision for the Bhorsha backend. Records use the Nygard format from [adr.github.io](https://adr.github.io). To add one, copy [template.md](template.md) and take the next number.

Rules:

- An accepted record is never rewritten. To change a decision, write a new record and mark the old one as superseded.
- Keep each record short enough to read in about two minutes.
- Dates are `unknown` unless a file in the repository shows the date.

| ADR | Title | Status | Date |
|-----|-------|--------|------|
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions | accepted | 2026-12-05 |
| [0002](0002-nestjs-modular-monolith.md) | NestJS modular monolith | accepted | unknown |
| [0003](0003-postgresql-typeorm-schema-from-image.md) | PostgreSQL with TypeORM, schema from the database image | accepted | unknown |
| [0004](0004-row-locks-for-seat-and-ride-accept.md) | Row locks and version checks for contested rows | accepted | unknown |
| [0005](0005-jwt-bearer-auth-with-global-guards.md) | JWT bearer authentication with global guards | accepted | unknown |
| [0006](0006-money-in-integer-paisa.md) | Money as integer paisa, fare locked at booking | accepted | unknown |

The product-level decisions (ADR-001 to ADR-027) are in the root [README.md](../../README.md), section 5. They use a different numbering and are not part of this index.
