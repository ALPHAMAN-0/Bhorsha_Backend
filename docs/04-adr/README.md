# Architecture Decision Records

This folder records the significant technical decisions of the Bhorsha backend in the [MADR 4.0](https://adr.github.io/madr/) format: one file per decision, numbered, never deleted. The product-level decisions are in the root [README.md](../../README.md), section 5. They use another numbering (ADR-001 to ADR-027) and are not listed here.

| ADR | Title | Status | Date |
|-----|-------|--------|------|
| [0001](0001-use-markdown-architectural-decision-records.md) | Use Markdown Architectural Decision Records | accepted | 2026-12-05 |
| [0002](0002-nestjs-modular-monolith.md) | NestJS modular monolith | accepted | 2026-11-06 |
| [0003](0003-postgresql-typeorm-schema-from-image.md) | PostgreSQL with TypeORM, schema from the database image | accepted | 2026-11-11 |
| [0004](0004-row-locks-for-seat-and-ride-accept.md) | Row locks and version checks for contested rows | accepted | 2026-11-12 |
| [0005](0005-jwt-bearer-auth-with-global-guards.md) | JWT bearer authentication with global guards | accepted | 2026-11-18 |
| [0006](0006-money-in-integer-paisa.md) | Money as integer paisa, fare locked at booking | accepted | 2026-11-12 |
| [0007](0007-one-response-envelope-and-error-shape.md) | One response envelope and one error shape | accepted | 2026-11-13 |

The dates of ADR-0002 to ADR-0007 are the earliest git evidence for each decision. They were backfilled from the code on 2026-12-05 and converted to MADR on 2026-12-06. The [template](template.md) is blank.

## Rules

- An accepted record is never rewritten. To change a decision, write a new record and mark the old one `superseded by ADR-NNNN`.
- Keep each record readable in about two minutes.
- Points that the repository does not state, and that were reconstructed, are marked `(inferred)`.

## Adding a decision

1. Copy [template.md](template.md) to the next free number: `NNNN-short-title.md`.
2. Fill it in with `status: proposed`, and put it in the same commit (or pull request) as the code change.
3. Set `status: accepted` when the change lands on `main`. Add a row to this table and to [arc42 §9](../02-arc42/09-architecture-decisions.md).
4. To change an accepted decision, write a new ADR and set the old one's status to `superseded by ADR-NNNN`. Do not edit the old ADR's content.
