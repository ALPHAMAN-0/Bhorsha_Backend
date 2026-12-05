# 5. Building block view

This section shows the building blocks of the API server, their responsibilities and their source paths. The diagrams are in the C4 pages.

## Level 1: the whole application

The application is one NestJS process. `AppModule` imports nine feature modules. The global guards are registered by the identity module, and the global exception filter by `AppModule`. The ledger module exists in the source tree but is not imported, so it is not part of the running app. See [C4 Level 2: Container](../03-c4-model/02-container.md) and [C4 Level 3: Component](../03-c4-model/03-component.md).

| Building block | Responsibility | Source path |
|---|---|---|
| Bootstrap | Starts Nest, sets the `api/v1` prefix, pipes and interceptors, and serves Swagger on `/api/docs` | `bhorsha/src/main.ts`, `bhorsha/src/app.setup.ts` |
| App module | Wires configuration, TypeORM (`synchronize` off) and the feature modules. Registers the global exception filter | `bhorsha/src/app.module.ts` |
| Root route | `GET` on the prefix returns a fixed text. It is the health check on Render | `bhorsha/src/app.controller.ts`, `bhorsha/src/app.service.ts` |
| Common | Guards, decorators, exception filter, interceptors, DTO helpers, money and transaction helpers | `bhorsha/src/common/` |
| Config | Start-up check of the required environment variables | `bhorsha/src/config/env.validation.ts` |
| Database | Placeholder for the TypeORM CLI data source. The migrations folder holds only a placeholder file | `bhorsha/src/database/data-source.ts`, `bhorsha/src/database/migrations/` |
| Identity | Self sign-up, login, JWT strategy, user list and edits, driver verification | `bhorsha/src/modules/identity/` |
| Fleet | Driver profile, online status and location, vehicles | `bhorsha/src/modules/fleet/` |
| Pricing | Fare rules (admin), fare calculation and quotes | `bhorsha/src/modules/pricing/` |
| Trips | Booking, rider views, cancel, driver accept, arrive, pickup, drop-off, ratings | `bhorsha/src/modules/trips/` |
| Sharing | Route offers, nearby offers, join requests and the seat transaction, driver invites | `bhorsha/src/modules/sharing/` |
| Safety | SOS for a ride or in general, sent by email | `bhorsha/src/modules/safety/` |
| Notify | Sends one email over SMTP | `bhorsha/src/modules/notify/` |
| Trust | Support cases, strikes and appeals | `bhorsha/src/modules/trust/` |
| Audit | Append-only audit log: write helper and read endpoints | `bhorsha/src/modules/audit/` |
| Ledger (planned) | Money ledger and payment providers. Skeleton only, not imported in `AppModule` | `bhorsha/src/modules/ledger/` |

The module boundaries are described in `bhorsha/README.md` ("Project structure"). A module writes only its own tables. The seat transaction is the one exception: it spans `sharing` and `trips` in one transaction (see [§6.3](06-runtime-view.md)).

## Level 2: trips and sharing

The two modules that hold the core feature are split by role. The diagram is in [C4 Level 3](../03-c4-model/03-component.md).

| Building block | Responsibility | Source path |
|---|---|---|
| RidesController and RidesService | Rider quote, booking with a locked fare, own rides, all rides (staff), ride detail, cancel | `bhorsha/src/modules/trips/rides.controller.ts`, `bhorsha/src/modules/trips/rides.service.ts` |
| DriverRidesController and DriverRidesService | Open requests within 3 km, accept, arrive, pickup with the PIN, drop-off | `bhorsha/src/modules/trips/driver-rides.controller.ts`, `bhorsha/src/modules/trips/driver-rides.service.ts` |
| RatingsController and RatingsService | Rating after a trip. Both people must have taken the ride, and nobody rates themselves. Once per direction (tested) | `bhorsha/src/modules/trips/ratings.controller.ts`, `bhorsha/src/modules/trips/ratings.service.ts` |
| Trip views | Shapes the ride and passenger responses. Shows the pickup PIN only to the rider who owns the seat | `bhorsha/src/modules/trips/trip-views.ts` |
| JoinRequestsController and JoinRequestsService | Nearby rides and offers, rider join requests, accept or decline (the seat transaction) | `bhorsha/src/modules/sharing/join-requests.controller.ts`, `bhorsha/src/modules/sharing/join-requests.service.ts` |
| RouteOffersService | Driver publishes a route offer with free seats, and withdraws it | `bhorsha/src/modules/sharing/route-offers.service.ts` |
| RideInvitesService | Driver invites a waiting rider going the same way | `bhorsha/src/modules/sharing/ride-invites.service.ts` |

## Notes for the other modules

- **Identity.** `AuthService` (register and login), `UsersService` (list, read, edit, deactivate), `DriverVerificationService` (verify or reject a driver), `JwtStrategy` (token check) and `PasswordService` (bcrypt). The global guards `JwtAuthGuard` and `RolesGuard` are registered here (`bhorsha/src/modules/identity/identity.module.ts`).
- **Fleet.** `DriversService` (profile, online status, location) and `VehiclesService` (create, list, update, soft delete). Their entities are `DriverProfile` and `Vehicle`.
- **Pricing.** `PricingService` computes the fare. `FareRulesService` lists and changes the rules, and holds the ceiling check.
- **Trust.** `CasesService`, `StrikesService` and `AppealsService`. Each one writes to the audit log. Shared helpers are in `bhorsha/src/modules/trust/locks.ts` and `bhorsha/src/modules/trust/request-context.ts`.
- **Audit.** `AuditLogsService.record()` takes an entity manager, so it writes in the caller's transaction. Only the trust module calls it today.
- **Ledger (planned).** `LedgerService`, `PaymentsService`, the fake provider and the bKash provider are empty placeholder classes. `bhorsha/src/modules/ledger/providers/payment-provider.ts` defines the provider interface and status types. The ledger's test files hold placeholder cases only. The module lists its own build order in `bhorsha/src/modules/ledger/ledger.module.ts`.

**Evidence:** `bhorsha/src/app.module.ts`, `bhorsha/src/modules/trips/trips.module.ts`, `bhorsha/src/modules/sharing/sharing.module.ts`, `bhorsha/src/modules/identity/identity.module.ts`, `bhorsha/src/modules/ledger/ledger.module.ts`, `bhorsha/README.md`
