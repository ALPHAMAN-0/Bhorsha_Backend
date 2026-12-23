---
status: superseded by ADR-0008
date: 2026-11-11
decision-makers: project maintainers
---

# PostgreSQL with TypeORM, schema from the database image

## Context and Problem Statement

The domain has rules that span rows: one live seat per rider, seats that never go below zero, a ride that cannot finish with a passenger still on board, and a fare that cannot change after the regulation freezes it. These rules need relational constraints and transactions. The course release must run on a laptop, and every team member must start with the same data. How should the database and its schema be managed?

## Decision Drivers

* Rules across rows must be enforced by the database, with transactions.
* Every team member runs the same schema and demo data with one command.
* The product design already names PostgreSQL and TypeORM (root `README.md` sections 4 and 17).

## Considered Options

* PostgreSQL with TypeORM entities, schema and demo data from a pinned Docker image
* TypeORM migrations in the repository
* A document database
* An ORM with its own schema management, such as Prisma

## Decision Outcome

Chosen option: "PostgreSQL with TypeORM entities, schema and demo data from a pinned Docker image", because the database enforces the cross-row rules, and every member gets the same schema and data from one image. The API uses TypeORM entities that map to those tables, with `synchronize` turned off. The app never creates or changes tables. PostgreSQL 16 runs from the image that `bhorsha/docker-compose.yml` pins.

### Consequences

* Good, because every member runs the same schema and demo data with one command.
* Good, because the database enforces key rules, so a bug in the code gives a 409 and not corrupt data. Examples are in `bhorsha/doc/databaseSQL.md`, sections 7 and 8.
* Good, because changing the schema means changing the image version, and the compose file pins that version.
* Bad, because schema changes are not visible in this repository. A reviewer cannot read the table definitions here.
* Bad, because entity classes under `bhorsha/src/modules/` must match the image by hand.
* Bad, because moving to a new image needs `docker compose down -v`, which deletes local data.

### Confirmation

`bhorsha/src/app.module.ts` sets `synchronize: false`. `bhorsha/docker-compose.yml` pins the image. The end-to-end tests in `bhorsha/test/` run against that image. No check compares the entities with the schema.

## Pros and Cons of the Options

### TypeORM migrations in the repository

* Good, because schema changes are reviewed with the code and the schema is visible in the repository.
* Bad, because each member needs more setup: a data source and a migration baseline.
* Bad, because it was not chosen for the course release. `bhorsha/doc/databaseSQL.md` mentions a baseline migration, but no migration file exists in `bhorsha/src/database/migrations/`, and `bhorsha/src/database/data-source.ts` is an empty placeholder. The repository lists migrations as not built yet (`bhorsha/README.md`).

### A document database

* Good, because each record can have its own shape.
* Bad, because seat counts and "one live seat per rider" need rules across rows and transactions.
* Rejected in `bhorsha/doc/databaseSQL.md`, section 1.

### An ORM with its own schema management, such as Prisma

* Good, because the schema file and the migrations live in one place.
* Bad, because it would replace the TypeORM entities that the code already uses (inferred).

## More Information

Backfilled on 2026-12-05 from the code and converted to MADR on 2026-12-06. Evidence: `bhorsha/docker-compose.yml`, `bhorsha/.env.example`, `bhorsha/src/app.module.ts`, `bhorsha/src/database/data-source.ts`, `bhorsha/src/database/migrations/`, `bhorsha/doc/databaseSQL.md`, `bhorsha/package.json`. TypeORM was added on 2026-11-11, and the PostgreSQL and TypeORM configuration on 2026-11-12. The original reasoning was not recorded; points marked (inferred) are reconstructed. See also [NFR-11 and NFR-12 in the RTM](../05-rtm/README.md#non-functional-requirements).
