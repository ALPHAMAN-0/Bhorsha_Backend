# 4. Solution strategy

The strategy has five parts. Each one links to the decision record that explains it.

| Area | Choice | Decision |
|---|---|---|
| Structure | One NestJS app with one module per domain area, in `bhorsha/src/modules/` | [ADR-0002](../adr/0002-nestjs-modular-monolith.md) |
| Data | PostgreSQL 16 with TypeORM entities that map to tables created outside the app | [ADR-0003](../adr/0003-postgresql-typeorm-schema-from-image.md) |
| Concurrency | Row locks (`SELECT ... FOR UPDATE`) and a `version` column on contested rows. The loser gets 409 | [ADR-0004](../adr/0004-row-locks-for-seat-and-ride-accept.md) |
| Security | Stateless JWT access tokens. Global guards check the token, reload the user and check the role | [ADR-0005](../adr/0005-jwt-bearer-auth-with-global-guards.md) |
| Money | Integer paisa in the database, Tk in the API. Fare locked at booking | [ADR-0006](../adr/0006-money-in-integer-paisa.md) |
| Errors | One exception filter maps every error to one JSON shape. Database rule violations become 409 | [ADR-0002](../adr/0002-nestjs-modular-monolith.md), [08](08-crosscutting-concepts.md) |

## How the strategy meets the goals

- **Correct money (goal 1).** Fares are computed in `bhorsha/src/modules/pricing/pricing.service.ts`. The fare is `min(solo or shared fare, ceiling)`. The result and its inputs are saved in a `pricing_snapshot`, so a dispute can be checked later.
- **No double assignment (goal 2).** A driver accept runs in a transaction that locks the ride row and checks `status` and `version` (`bhorsha/src/modules/trips/driver-rides.service.ts`). A seat is taken in one transaction that locks the offer, the ride and the request in a fixed order (`bhorsha/src/modules/sharing/join-requests.service.ts`). The order is set in `bhorsha/doc/databaseSQL.md` section 9.
- **Predictable API (goal 3).** A DTO is required for each body. Responses use one envelope (`bhorsha/src/common/interceptors/transform.interceptor.ts`).
- **Accountability (goal 4).** Routes that need a role are marked with `@Roles()`. Some rules sit in services, such as "only the owner of a vehicle can edit it". The database triggers refuse an appeal decided by the officer who issued the strike.
- **Low cost (goal 5).** Docker runs the database and Mailpit locally. Render and Neon host the demo for free (ADR-0003, [07](07-deployment-view.md)).

## Choices deferred to later

The root README sets the target design (Redis for live location, sockets, a push model with offers, OSRM distances). The course release uses simpler choices, listed in the root README section 26:

- Drivers poll for open requests. The first accept wins. The design's wave-based dispatch is not built.
- Locations are saved as a latitude and longitude pair on the driver's profile row. Redis is not used.
- Distances are straight-line, or the distance the client sends.
- Clients poll GET /rides/:id. There are no sockets.
