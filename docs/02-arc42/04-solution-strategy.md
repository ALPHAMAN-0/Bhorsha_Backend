# 4. Solution strategy

This section gives the main technology and structure choices, how each one meets a quality goal from §1, and what the course release defers.

| Goal or problem | Approach | Decision |
|---|---|---|
| Structure | One NestJS application with one module per domain area, in `bhorsha/src/modules/` | [ADR-0002](../04-adr/0002-nestjs-modular-monolith.md) |
| Data | PostgreSQL 16, with TypeORM entities that map to tables created outside the app | [ADR-0003](../04-adr/0003-postgresql-typeorm-schema-from-image.md) |
| Concurrency | Row locks (`SELECT ... FOR UPDATE`) and a `version` column on contested rows. The loser gets a 409 | [ADR-0004](../04-adr/0004-row-locks-for-seat-and-ride-accept.md) |
| Security | Stateless JWT access tokens. Global guards check the token, reload the user and check the role | [ADR-0005](../04-adr/0005-jwt-bearer-auth-with-global-guards.md) |
| Money | Whole paisa in the database, Tk in the API. Fare locked at booking | [ADR-0006](../04-adr/0006-money-in-integer-paisa.md) |
| Errors and responses | One success envelope and one error filter for every route. Database rule violations become 409 | [ADR-0007](../04-adr/0007-one-response-envelope-and-error-shape.md), [§8](08-crosscutting-concepts.md) |
| Hosting | Docker for the database and the mail catcher locally. Render and Neon for the free demo | [C4 deployment view](../03-c4-model/05-deployment.md), [§7](07-deployment-view.md) |

## How the strategy meets the quality goals

- **Correct money (goal 1).** Fares are computed in `bhorsha/src/modules/pricing/pricing.service.ts`. The locked fare is `min(solo or shared fare, ceiling)`. The result and its inputs are saved in a `pricing_snapshot`, so a dispute can be checked later.
- **No double assignment (goal 2).** A driver accept runs in a transaction that locks the ride row and checks `status` and `version` (`bhorsha/src/modules/trips/driver-rides.service.ts`). A seat is taken in one transaction that locks the offer, the ride and the request in a fixed order (`bhorsha/src/modules/sharing/join-requests.service.ts`). The order is set in `bhorsha/doc/databaseSQL.md`, section 9.
- **Security and accountability (goal 3).** Routes that need a role are marked with `@Roles()`. Ownership rules are in the services, for example only the owner of a vehicle can edit it. The trust module writes audit entries, and the database refuses an appeal decided by the officer who issued the strike (see [§6, Other flows](06-runtime-view.md#other-flows) and [§8](08-crosscutting-concepts.md)).
- **Predictable API (goal 4).** A DTO is required for each body. Every success and error uses one shape (`bhorsha/src/common/interceptors/transform.interceptor.ts`, `bhorsha/src/common/filters/all-exceptions.filter.ts`).

## Choices deferred to later

The root README sets the target design: Redis for live location, sockets, a push model with offers, and OSRM distances. The course release uses simpler choices, listed in the root README section 26:

- Drivers poll for open requests. The first accept wins. The design's wave-based dispatch is not built.
- Locations are saved as a latitude and longitude pair on the driver's profile row. Redis is not used.
- Distances are straight-line, or the distance the client sends.
- Clients poll `GET /rides/:id`. There are no sockets.
- Refresh tokens and logout are not built (see [ADR-0005](../04-adr/0005-jwt-bearer-auth-with-global-guards.md)).

**Evidence:** `bhorsha/src/modules/pricing/pricing.service.ts`, `bhorsha/src/modules/trips/driver-rides.service.ts`, `bhorsha/src/modules/sharing/join-requests.service.ts`, `bhorsha/doc/databaseSQL.md`, `bhorsha/src/common/interceptors/transform.interceptor.ts`, `bhorsha/src/common/filters/all-exceptions.filter.ts`, root `README.md` (section 26)
