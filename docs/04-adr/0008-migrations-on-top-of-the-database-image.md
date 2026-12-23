---
status: accepted
date: 2026-12-07
decision-makers: project maintainers
---

# Migrations on top of the database image

## Context and Problem Statement

[ADR-0003](0003-postgresql-typeorm-schema-from-image.md) takes the whole schema from a pinned Docker image. The product features after the course release need new tables: sessions, payments, the ledger, dispatch, flood reports and more. A change inside an image cannot be read in a pull request. It also deletes local data, and it cannot reach the hosted database on Neon, which is not started from the image. How should the schema change?

## Decision Drivers

* A reviewer reads a schema change together with the code that needs it.
* A database that already holds data gets the change without a reset.
* Every team member keeps the demo data of the image.

## Considered Options

* TypeORM migrations on top of the image
* A new image version for each change
* All tables in migrations, without the image

## Decision Outcome

Chosen option: "TypeORM migrations on top of the image", because a change is reviewed with its code and reaches every database, and the image still gives each member the 13 base tables and the demo data. New tables, columns, types and triggers are written as SQL in `bhorsha/src/database/migrations/`. `pnpm migration:run` applies them on a laptop, CI applies them before the end-to-end tests, and Render applies them at each start. `synchronize` stays off.

This record supersedes ADR-0003. PostgreSQL 16, the TypeORM entities and the image for the base schema stay as that record describes them.

### Consequences

* Good, because the 24 migrations show how the schema grew, each next to the code of its feature.
* Good, because a deploy brings the hosted database up to date. If a migration fails, the new version does not start.
* Good, because each migration has a way back (`pnpm migration:revert`).
* Bad, because the API does not work on a database that has only the image. Each member runs the migrations after a pull.
* Bad, because the base tables are still not readable in this repository. The image records its own baseline migration, but the file is not here, so a new database still starts from the image.
* Bad, because entity classes must still match the tables by hand.

### Confirmation

The end-to-end job in `.github/workflows/ci.yml` starts the image, runs all migrations and then the tests. 16 of the migrations have a unit test next to them. No check compares the entities with the tables.

## Pros and Cons of the Options

### A new image version for each change

* Good, because one pull gives a member the finished schema.
* Bad, because nobody can review the change, and local data is lost with each version.
* Bad, because the hosted database would need a second way to change.

### All tables in migrations, without the image

* Good, because the whole schema would be in the repository.
* Bad, because the base tables, their triggers and the demo data would have to be rewritten as migrations (inferred).

## More Information

Evidence: `bhorsha/src/database/data-source.ts`, `bhorsha/src/database/migrations/`, `bhorsha/package.json`, `render.yaml`. The first migration was added on 2026-12-07. Points marked (inferred) are reconstructed. See [NFR-11 in the RTM](../05-rtm/README.md#non-functional-requirements) and [R8 in arc42 §11](../02-arc42/11-risks-and-technical-debt.md).
