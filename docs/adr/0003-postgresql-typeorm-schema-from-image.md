# ADR-0003: PostgreSQL with TypeORM, schema from the database image

**Date**: unknown
**Status**: accepted
**Deciders**: repository maintainers
**Backfilled**: yes, reconstructed from the code on 2026-12-05. The original decision date is unknown; the earliest evidence is the current source tree.

## Context

The domain has rules that span rows: one live seat per rider, seats that never go below zero, a ride that cannot finish with a passenger still on board, and a fare that cannot change after the regulation freezes it. These rules need relational constraints and transactions. The product design chose PostgreSQL and TypeORM (root `README.md` sections 4 and 17). The course release must run on a laptop, and it must be easy for every team member to start with the same data.

## Decision

We use PostgreSQL 16. The schema and demo data come from a pinned Docker image in `bhorsha/docker-compose.yml`. The API uses TypeORM entities that map to those tables, with `synchronize` turned off. The app never creates or changes tables.

## Alternatives Considered

### Alternative 1: TypeORM migrations in the repository

- **Pros**: Schema changes are reviewed with the code. The schema is visible in the repository.
- **Cons**: More setup for each member. Needs a data source and a migration baseline.
- **Why not**: Not chosen for the course release. `bhorsha/doc/databaseSQL.md` mentions a baseline migration, but no migration file is in `bhorsha/src/database/migrations/`, and `bhorsha/src/database/data-source.ts` is an empty placeholder. The repository lists migrations as not built yet (`bhorsha/README.md`).

### Alternative 2: A document database

- **Pros**: Flexible shape for each record.
- **Cons**: Seat counts and "one live seat per rider" need cross-row rules and transactions.
- **Why not**: Rejected in `bhorsha/doc/databaseSQL.md` section 1.

### Alternative 3: An ORM with its own schema management, such as Prisma

- **Pros**: Schema file and migrations in one place.
- **Cons**: Would replace the TypeORM entities used across the code.
- **Why not**: Not discussed in the repository. The code already uses TypeORM entities and `QueryRunner`. (inferred)

## Consequences

### Positive

- Every member runs the same schema and demo data with one command.
- The database enforces key rules, so a bug in the code gives a 409, not corrupt data. Examples are listed in `bhorsha/doc/databaseSQL.md` sections 7 and 8.
- Changing the schema means changing the image version. The compose file pins the version.

### Negative

- Schema changes are not visible in this repository. A reviewer cannot read the table definitions here.
- Entity classes under `bhorsha/src/modules/` must match the image by hand.
- Moving to a new image needs `docker compose down -v`, which deletes local data.

### Risks

- Entity and table can drift apart without any test failing, because the e2e tests run against the image. A check comparing entities with the schema would close this gap.
