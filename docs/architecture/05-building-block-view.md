# 5. Building block view

## Level 1: the whole application

The application is one NestJS process. `AppModule` imports nine feature modules. The global guards, filter and interceptors are registered by the modules that own them. The ledger module exists in the source tree but is not imported, so it is not part of the running app.

```mermaid
flowchart TB
    subgraph app["Bhorsha API, one NestJS process"]
        common["common<br/>guards, filters, interceptors, transaction helpers"]
        identity["identity<br/>register, login, users, driver verification"]
        fleet["fleet<br/>driver profile, status, location, vehicles"]
        pricing["pricing<br/>fare rules, quotes, ceiling"]
        trips["trips<br/>rides, passengers, driver actions, ratings"]
        sharing["sharing<br/>route offers, join requests, invites"]
        safety["safety<br/>SOS"]
        notify["notify<br/>SMTP email"]
        trust["trust<br/>cases, strikes, appeals"]
        audit["audit<br/>audit log"]
        ledger["ledger<br/>planned, not imported"]
    end

    db[("PostgreSQL 16")]
    smtp["SMTP server"]

    identity --> db
    fleet --> db
    pricing --> db
    trips --> db
    sharing --> db
    trust --> db
    audit --> db
    trips --> fleet
    trips --> pricing
    sharing --> trips
    sharing --> pricing
    safety --> trips
    safety --> notify
    trust --> audit
    notify --> smtp
    identity -.->|"global guards"| common
    trips -.->|"DTOs and envelope"| common
```

| Block | Responsibility | Source path |
|---|---|---|
| Bootstrap | Starts Nest, sets the prefix, pipes and interceptors, serves Swagger on /api/docs | `bhorsha/src/main.ts`, `bhorsha/src/app.setup.ts` |
| App module | Wires config, TypeORM (synchronize off) and the feature modules; registers the global filter | `bhorsha/src/app.module.ts` |
| Root route | `GET` on the prefix returns a fixed text. Used as the health check on Render | `bhorsha/src/app.controller.ts`, `bhorsha/src/app.service.ts` |
| common | Guards, decorators, exception filter, interceptors, DTO helpers, money and transaction helpers | `bhorsha/src/common/` |
| config | Start-up check of required environment variables | `bhorsha/src/config/env.validation.ts` |
| database | Placeholder for the TypeORM CLI data source. The migrations folder holds only a placeholder file | `bhorsha/src/database/data-source.ts`, `bhorsha/src/database/migrations/` |
| identity | Self sign-up, login, JWT strategy, user list and edits, driver verification | `bhorsha/src/modules/identity/` |
| fleet | Driver profile, online status and location, vehicles | `bhorsha/src/modules/fleet/` |
| pricing | Fare rules (admin), fare calculation and quotes | `bhorsha/src/modules/pricing/` |
| trips | Booking, rider views, cancel, driver accept, arrive, pickup, drop-off, ratings | `bhorsha/src/modules/trips/` |
| sharing | Route offers, nearby offers, join requests and the seat transaction, driver invites | `bhorsha/src/modules/sharing/` |
| safety | SOS for a ride or general, sent by email | `bhorsha/src/modules/safety/` |
| notify | Sends one email over SMTP | `bhorsha/src/modules/notify/` |
| trust | Support cases, strikes and appeals | `bhorsha/src/modules/trust/` |
| audit | Append-only audit log: write helper and read endpoints | `bhorsha/src/modules/audit/` |
| ledger (planned) | Money ledger and payment providers. Skeleton only, not imported in `AppModule` | `bhorsha/src/modules/ledger/` |

Module boundaries (`bhorsha/README.md`, "Project structure"): a module writes only its own tables. The seat transaction is the one exception. It spans `sharing` and `trips` in one transaction (see [06](06-runtime-view.md)).

## Level 2: trips and sharing

The two modules that hold the core feature are split by role.

```mermaid
flowchart LR
    subgraph trips["trips module"]
        ridesCtl["RidesController<br/>rider and staff routes"]
        ridesSvc["RidesService<br/>quote, book, cancel, seat helpers"]
        driverCtl["DriverRidesController<br/>driver routes"]
        driverSvc["DriverRidesService<br/>open list, accept, arrive, pickup, drop-off"]
        ratingsSvc["RatingsService<br/>ratings after a trip"]
    end

    subgraph sharing["sharing module"]
        joinCtl["JoinRequestsController"]
        joinSvc["JoinRequestsService<br/>nearby, ask to join, accept or decline"]
        offerSvc["RouteOffersService<br/>publish and withdraw offers"]
        inviteSvc["RideInvitesService<br/>driver invites a waiting rider"]
    end

    joinSvc --> ridesSvc
    inviteSvc --> ridesSvc
    driverSvc --> ridesSvc
    ridesSvc --> pricing["PricingService"]
    driverSvc --> fleet["DriversService and VehiclesService"]
```

| Block | Responsibility | Source path |
|---|---|---|
| RidesController and RidesService | Rider quote, booking with a locked fare, own rides, all rides (staff), ride detail, cancel | `bhorsha/src/modules/trips/rides.controller.ts`, `bhorsha/src/modules/trips/rides.service.ts` |
| DriverRidesController and DriverRidesService | Open requests within 3 km, accept, arrive, pickup with PIN, drop-off | `bhorsha/src/modules/trips/driver-rides.controller.ts`, `bhorsha/src/modules/trips/driver-rides.service.ts` |
| RatingsController and RatingsService | Rating after a trip. Both people must have taken the ride, and nobody can rate themselves. Once per direction (tested) | `bhorsha/src/modules/trips/ratings.controller.ts`, `bhorsha/src/modules/trips/ratings.service.ts` |
| Views | Shapes the ride and passenger responses; shows the PIN only to the rider who owns the seat | `bhorsha/src/modules/trips/trip-views.ts` |
| JoinRequestsController and JoinRequestsService | Nearby rides and offers, rider join requests, accept or decline (seat transaction) | `bhorsha/src/modules/sharing/join-requests.controller.ts`, `bhorsha/src/modules/sharing/join-requests.service.ts` |
| RouteOffersService | Driver publishes a route offer with free seats; withdraws it | `bhorsha/src/modules/sharing/route-offers.service.ts` |
| RideInvitesService | Driver invites a waiting rider going the same way | `bhorsha/src/modules/sharing/ride-invites.service.ts` |

## Level 2 notes for the other modules

- **identity**: `AuthService` (register and login), `UsersService` (list, read, edit, deactivate), `DriverVerificationService` (verify or reject a driver), `JwtStrategy` (token check), `PasswordService` (bcrypt). Global guards `JwtAuthGuard` and `RolesGuard` are registered here (`bhorsha/src/modules/identity/identity.module.ts`).
- **fleet**: `DriversService` (profile, online status, location) and `VehiclesService` (create, list, update, soft delete). Their entities are `DriverProfile` and `Vehicle`.
- **pricing**: `PricingService` computes the fare. `FareRulesService` lists and changes rules. The ceiling check is in `FareRulesService`.
- **trust**: `CasesService`, `StrikesService` and `AppealsService`. Each one writes to the audit log. Shared helpers are in `bhorsha/src/modules/trust/locks.ts` and `bhorsha/src/modules/trust/request-context.ts`.
- **audit**: `AuditLogsService.record()` takes an entity manager, so it writes in the caller's transaction. Only the trust module calls it today.
- **ledger (planned)**: `LedgerService`, `PaymentsService`, the fake provider and the bKash provider are empty classes with TODO comments. `bhorsha/src/modules/ledger/providers/payment-provider.ts` defines the provider interface and status types. Their tests are `it.todo` placeholders. The module lists its own build order in `bhorsha/src/modules/ledger/ledger.module.ts`.

## Tests

| Area | Files |
|---|---|
| Unit tests (Vitest, no database) | `bhorsha/src/modules/identity/auth.service.spec.ts`, `bhorsha/src/modules/identity/users.service.spec.ts`, `bhorsha/src/modules/identity/driver-verification.service.spec.ts`, `bhorsha/src/modules/pricing/pricing.service.spec.ts`, `bhorsha/src/modules/pricing/fare-rules.service.spec.ts`, `bhorsha/src/common/guards/jwt-auth.guard.spec.ts`, `bhorsha/src/common/guards/roles.guard.spec.ts`, `bhorsha/src/common/filters/all-exceptions.filter.spec.ts` |
| End-to-end (needs the database) | `bhorsha/test/all-endpoints.e2e-spec.ts`, `bhorsha/test/seat-concurrency-50.e2e-spec.ts`, `bhorsha/test/rider-lifecycle.e2e-spec.ts`, `bhorsha/test/app.e2e-spec.ts` |
| Placeholders | `bhorsha/test/payments.e2e-spec.ts`, `bhorsha/test/payment-concurrency-50.e2e-spec.ts`, `bhorsha/src/modules/ledger/payments.service.spec.ts`, `bhorsha/src/modules/ledger/ledger.service.spec.ts` |
