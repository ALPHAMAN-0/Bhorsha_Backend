# ADR-0002: NestJS modular monolith

**Date**: unknown
**Status**: accepted
**Deciders**: repository maintainers
**Backfilled**: yes, reconstructed from the code on 2026-12-05. The original decision date is unknown; the earliest evidence is the current source tree.

## Context

The backend is built by a small student team in one course term. The domain has money, seats and roles, and some operations must change several tables at once in a single transaction, such as taking the last seat. The product design wants clear module boundaries so that parts could be split out later (root `README.md`, product ADR-002). The code uses TypeScript throughout.

## Decision

We build the backend as one NestJS 12 application in `bhorsha/`. Each domain area is a NestJS module under `bhorsha/src/modules/`. A module writes only its own tables. Other modules call the services that a module exports.

## Alternatives Considered

### Alternative 1: Separate services for each domain

- **Pros**: Each area can scale and deploy on its own.
- **Cons**: Money and seat changes would need distributed transactions or messaging. More services to run and to test.
- **Why not**: The seat transaction must be one database transaction (`bhorsha/doc/databaseSQL.md` section 1). The database notes say a team of four cannot run that many services.

### Alternative 2: Plain Express or Fastify without a framework

- **Pros**: Less framework to learn. Smaller start-up.
- **Cons**: Guards, validation pipes and Swagger generation would need to be built by hand.
- **Why not**: The repository uses NestJS decorators for guards, DTO validation and Swagger (`bhorsha/src/app.setup.ts`, `bhorsha/src/main.ts`). Not discussed in the repository. (inferred)

### Alternative 3: Frontend framework that also runs the backend

- **Pros**: One project. The product uses Next.js for its apps.
- **Cons**: Business rules would sit next to UI code.
- **Why not**: The product design puts all rules in one backend that clients call (root `README.md` section 8, product ADR-003). This course release has no frontend.

## Consequences

### Positive

- Module boundaries are visible in `bhorsha/src/app.module.ts` and in each module file.
- Guards, pipes, interceptors and filters apply to every route in one place.
- Swagger is generated from the same decorators, so the docs match the code.

### Negative

- All modules share one process and one database pool.
- The ledger module is written but not imported. A module like that can look finished when it is not.

### Risks

- Module boundaries depend on discipline. Nothing in the build stops one module from reading another module's tables in raw SQL. Some services do run raw SQL on other modules' tables, for example the join-request service reads `rides` directly.
