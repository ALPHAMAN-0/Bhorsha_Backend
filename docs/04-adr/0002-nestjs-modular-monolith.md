---
status: accepted
date: 2026-11-06
decision-makers: project maintainers
---

# NestJS modular monolith

## Context and Problem Statement

A small student team builds the backend in one course term. The domain has money, seats and roles. Some operations must change several tables in one transaction, such as taking the last seat. The product design wants clear module boundaries so that parts could be split out later (root `README.md`, product ADR-002). The code uses TypeScript throughout. How should the backend be structured?

## Decision Drivers

* A seat, its ride and its passenger row must change in one database transaction.
* Small team, one course term, and a run on a laptop at no cost.
* Clear boundaries between domain areas, so that a later split stays possible.

## Considered Options

* NestJS modular monolith: one process, one NestJS module per domain area
* Separate services for each domain
* Plain Express or Fastify without a framework
* A full-stack framework that also serves the user interface

## Decision Outcome

Chosen option: "NestJS modular monolith", because one database transaction can cover the seat, the ride and the passenger rows, and NestJS gives guards, pipes, interceptors and Swagger from the same decorators. The backend is one NestJS 12 application in `bhorsha/`. Each domain area is a NestJS module under `bhorsha/src/modules/`, and a module writes only its own tables.

### Consequences

* Good, because module boundaries are visible in `bhorsha/src/app.module.ts` and in each module file.
* Good, because guards, pipes, interceptors and filters apply to every route in one place.
* Good, because Swagger is generated from the same decorators, so the API documentation follows the code.
* Bad, because all modules share one process and one database pool.
* Bad, because the ledger module is written but not imported. A module like that can look finished when it is not.
* Bad, because nothing in the build stops one module from reading another module's tables in raw SQL. The join-request service reads the `rides` table directly.

### Confirmation

`bhorsha/src/app.module.ts` imports the feature modules, and the ledger module is absent from that list. A review checks that a module writes only its own tables. No automated check exists.

## Pros and Cons of the Options

### Separate services for each domain

* Good, because each area can scale and deploy on its own.
* Bad, because money and seat changes would need distributed transactions or messaging.
* Bad, because more services would need to run and to be tested.

### Plain Express or Fastify without a framework

* Good, because there is less framework to learn and the start-up is smaller.
* Bad, because guards, validation pipes and Swagger generation would be built by hand (inferred).

### Full-stack framework that also serves the user interface

* Good, because it is one project, and the product apps use Next.js.
* Bad, because business rules would sit next to UI code. The product design puts the rules in one backend that clients call (root `README.md` section 8, product ADR-003). This course release has no frontend.

## More Information

Backfilled on 2026-12-05 from the code and converted to MADR on 2026-12-06. Evidence: `bhorsha/src/app.module.ts`, `bhorsha/src/main.ts`, `bhorsha/src/app.setup.ts`, `bhorsha/src/modules/`, `bhorsha/package.json`. NestJS was first added on 2026-11-06, and the module layout came in on 2026-11-12. The original reasoning was not recorded; points marked (inferred) are reconstructed. Related: [ADR-0003](0003-postgresql-typeorm-schema-from-image.md), [ADR-0004](0004-row-locks-for-seat-and-ride-accept.md).
