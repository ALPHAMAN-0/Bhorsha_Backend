# 4. Solution strategy

This section gives the main technology and structure choices, how each one meets a quality goal from §1, and where the code is simpler than the target design.

| Goal or problem | Approach | Decision |
|---|---|---|
| Structure | One NestJS application with one module per domain area, in `bhorsha/src/modules/` | [ADR-0002](../04-adr/0002-nestjs-modular-monolith.md) |
| Data | PostgreSQL 16, with TypeORM entities and raw SQL. The base tables come from the database image, and migrations add the newer ones | [ADR-0003](../04-adr/0003-postgresql-typeorm-schema-from-image.md), [ADR-0008](../04-adr/0008-migrations-on-top-of-the-database-image.md) |
| Concurrency | Row locks (`SELECT ... FOR UPDATE`) and a `version` column on contested rows. The loser gets a 409 | [ADR-0004](../04-adr/0004-row-locks-for-seat-and-ride-accept.md) |
| Security | Short JWT access tokens that name a session, and refresh tokens that work once. Global guards check the token, the session, the user and the role | [ADR-0005](../04-adr/0005-jwt-bearer-auth-with-global-guards.md), [ADR-0009](../04-adr/0009-refresh-token-sessions.md) |
| Money | Whole paisa in the database, Tk in the API. Fare locked at booking. One module moves money, in a double-entry ledger, and the payment provider sits behind an interface | [ADR-0006](../04-adr/0006-money-in-integer-paisa.md), [ADR-0010](../04-adr/0010-double-entry-ledger-with-a-provider-interface.md) |
| Finding a driver, live updates | A ride is offered to one driver at a time, then to three. Socket.IO sends the events, and REST keeps all commands. Redis is optional | [ADR-0011](../04-adr/0011-pushed-offers-over-sockets-with-optional-redis.md) |
| Errors and responses | One success envelope and one error filter for every route. Database rule violations become 409 | [ADR-0007](../04-adr/0007-one-response-envelope-and-error-shape.md), [§8](08-crosscutting-concepts.md) |
| Hosting | Docker for the database and the mail catcher locally, or for everything. GitHub Actions for CI and for the image of the API. Render and Neon for the free demo, deployed when every check has passed | [C4 deployment view](../03-c4-model/05-deployment.md), [§7](07-deployment-view.md) |

## How the strategy meets the quality goals

- **Correct money (goal 1).** Fares are computed in `bhorsha/src/modules/pricing/pricing.service.ts`. The locked fare is `min(solo or shared fare, ceiling)`. The result and its inputs are saved in a `pricing_snapshot`, so a dispute can be checked later. Money moves only through `bhorsha/src/modules/ledger/ledger.service.ts`, and the database refuses a transfer that does not sum to zero.
- **No double assignment (goal 2).** A driver accept runs in a transaction that locks the ride row and checks the driver's offer, `status` and `version` (`bhorsha/src/modules/trips/driver-rides.service.ts`). A seat is taken in one transaction that locks the offer, the ride and the request in a fixed order (`bhorsha/src/modules/sharing/join-requests.service.ts`). The order is set in `bhorsha/doc/databaseSQL.md`, section 9.
- **Security and accountability (goal 3).** Routes that need a role are marked with `@Roles()`. Ownership rules are in the services, for example only the owner of a vehicle can edit it. The trust module writes its audit entries in the same transaction as the change. An interceptor writes one for most other write routes. The database refuses an appeal decided by the officer who issued the strike (see [§6, Other flows](06-runtime-view.md#other-flows) and [§8](08-crosscutting-concepts.md)).
- **Predictable API (goal 4).** A DTO checks each body, except on six routes of the trust module. Every success and error uses one shape (`bhorsha/src/common/interceptors/transform.interceptor.ts`, `bhorsha/src/common/filters/all-exceptions.filter.ts`).

## Choices deferred to later

The root README sets the target design. The code uses simpler choices in these places:

- Distances are straight-line, or a longer distance that the client sends. Travel times come from fixed speeds and fixed rush hours. OSRM and Barikoi are not connected.
- One API process serves requests, holds the sockets and runs the timed jobs. The design has a separate worker with queues.
- Without `REDIS_URL`, live positions and socket tickets stay in the memory of that process. The last position of a driver is also saved on the profile row.
- There are no push notifications. An app must be open to get an offer, and it can also ask over REST.
- There is no outbox. A live event goes out after the commit and is not sent again, so a client reads the state over REST after a reconnect.
- Surge counts requests and drivers within 3 km, not in H3 cells. It is switched off by default.
- Uploaded files are stored in PostgreSQL, not in object storage.

**Evidence:** `bhorsha/src/modules/pricing/pricing.service.ts`, `bhorsha/src/modules/trips/driver-rides.service.ts`, `bhorsha/src/modules/sharing/join-requests.service.ts`, `bhorsha/src/modules/ledger/ledger.service.ts`, `bhorsha/src/modules/dispatch/dispatch.service.ts`, `bhorsha/src/modules/realtime/realtime.module.ts`, `bhorsha/src/modules/pricing/travel-time.ts`, `bhorsha/doc/databaseSQL.md`, `bhorsha/src/common/interceptors/transform.interceptor.ts`, `bhorsha/src/common/filters/all-exceptions.filter.ts`, root `README.md` (sections 5 and 8)
