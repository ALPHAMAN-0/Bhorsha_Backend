# 5. Building block view

This section shows the building blocks of the API server and of the driver app, their responsibilities and their source paths. The diagrams are in the C4 pages.

## Level 1: the whole application

The repository holds two apps. The driver app is the last row of the table. The API is one NestJS process with thirteen feature modules. `AppModule` imports twelve of them, and the trips module imports dispatch. The global guards are registered by the identity module, and the global exception filter by `AppModule`. See [C4 Level 2: Container](../03-c4-model/02-container.md) and [C4 Level 3: Component](../03-c4-model/03-component.md).

| Building block | Responsibility | Source path |
|---|---|---|
| Bootstrap | Starts Nest, sets the `api/v1` prefix, pipes, interceptors, CORS and the Socket.IO adapter, and serves Swagger on `/api/docs` | `bhorsha/src/main.ts`, `bhorsha/src/app.setup.ts` |
| App module | Wires configuration, TypeORM (`synchronize` off) and the feature modules. Registers the global exception filter | `bhorsha/src/app.module.ts` |
| Root route | `GET` on the prefix returns a fixed text. It is the health check on Render | `bhorsha/src/app.controller.ts`, `bhorsha/src/app.service.ts` |
| Common | Guards, decorators, exception filter, interceptors, middleware, idempotency keys, the rate limiter, the timed-job helper, money and transaction helpers | `bhorsha/src/common/` |
| Config | Start-up check of the environment variables, and the list of allowed origins | `bhorsha/src/config/env.validation.ts`, `bhorsha/src/config/cors.ts` |
| Database | The data source of the TypeORM command line, and 24 migrations that add 26 tables to the base schema | `bhorsha/src/database/data-source.ts`, `bhorsha/src/database/migrations/` |
| Identity | Self sign-up with a one-time code, login, sessions, JWT strategy, user list and edits, emergency contact, driver verification | `bhorsha/src/modules/identity/` |
| Fleet | Driver profile, online status and location, vehicles, driver papers, heading home | `bhorsha/src/modules/fleet/` |
| Pricing | Versioned fare rules (admin), fare calculation with surge, jam protection | `bhorsha/src/modules/pricing/` |
| Dispatch | Ranks nearby drivers and offers them a ride, one by one and then three at once | `bhorsha/src/modules/dispatch/` |
| Trips | Booking, rider views, cancel and its fee, driver accept, arrive, pickup, drop-off, handover, chat, women-only rides, ratings | `bhorsha/src/modules/trips/` |
| Sharing | Route offers, nearby offers, join requests and the seat transaction, driver invites, share prompts, automatic matching | `bhorsha/src/modules/sharing/` |
| Ledger | Double-entry ledger, payments and refunds, payment providers, earnings and dues, nightly reconciliation | `bhorsha/src/modules/ledger/` |
| Flood | Flood reports and votes, zone rules, and the check of a route against both | `bhorsha/src/modules/flood/` |
| Realtime | Socket.IO namespaces, live positions, breadcrumbs, the live map for staff | `bhorsha/src/modules/realtime/` |
| Safety | SOS for a ride or in general: email, SMS, alert to the ops console, tracking link, list for staff | `bhorsha/src/modules/safety/` |
| Notify | Sends an email over SMTP or Resend. Holds the SMS provider interface | `bhorsha/src/modules/notify/` |
| Trust | Support cases with evidence, strikes, suspensions and appeals | `bhorsha/src/modules/trust/` |
| Audit | Append-only audit log and the request log: write helpers and read endpoints | `bhorsha/src/modules/audit/` |
| Driver app | The screens of a driver, as a static web page. It has no business rules: it asks the API and shows the answer | `driver-app/` |

The module boundaries are described in `bhorsha/README.md` ("Project structure"). The rule is that a module writes only its own tables. The seat transaction follows it: `sharing` and `trips` work in one transaction, and each writes its own tables (see [§6.3](06-runtime-view.md)). Five modules also write a table of another module directly ([R29](11-risks-and-technical-debt.md)):

- `sharing` marks a ride as women-only in `rides`.
- `dispatch` keeps the state of a search in the `dispatch_*` columns of `rides`.
- `trips` expires open rows in `join_requests` when a ride goes back to the search, and saves a rider's gender in `users`.
- `trust` sets `users.suspended_until`, and sets a suspended driver offline in `driver_profiles`.
- `identity` creates and verifies rows in `driver_profiles`.

## Level 2: trips and sharing

The two modules that hold the core feature are split by role. The diagram is in [C4 Level 3](../03-c4-model/03-component.md).

| Building block | Responsibility | Source path |
|---|---|---|
| RidesController and RidesService | Rider quote, booking with a locked fare, payment of a seat, own rides, all rides (staff), ride detail, cancel | `bhorsha/src/modules/trips/rides.controller.ts`, `bhorsha/src/modules/trips/rides.service.ts` |
| DriverRidesController and DriverRidesService | Offers for the driver, accept, arrive, pickup with the PIN, drop-off, no-show, change as ride credit | `bhorsha/src/modules/trips/driver-rides.controller.ts`, `bhorsha/src/modules/trips/driver-rides.service.ts` |
| RatingsController and RatingsService | Rating after a trip. Both people must have taken the ride, and nobody rates themselves. Once per direction (tested) | `bhorsha/src/modules/trips/ratings.controller.ts`, `bhorsha/src/modules/trips/ratings.service.ts` |
| HandoverController and HandoverService | Breakdown report, the search for another driver, and the end of the ride after 10 minutes | `bhorsha/src/modules/trips/handover.controller.ts`, `bhorsha/src/modules/trips/handover.service.ts` |
| RideChatController and RideChatService | Messages between a rider and the driver, with phone numbers hidden | `bhorsha/src/modules/trips/ride-chat.controller.ts`, `bhorsha/src/modules/trips/ride-chat.service.ts` |
| CancellationFeeService and WomenOnlyService | The fee for a late cancel, and the rules of women-only rides | `bhorsha/src/modules/trips/cancellation-fee.service.ts`, `bhorsha/src/modules/trips/women-only.service.ts` |
| Trip views | Shapes the ride and passenger responses. Shows the pickup PIN only to the rider who owns the seat | `bhorsha/src/modules/trips/trip-views.ts` |
| JoinRequestsController and JoinRequestsService | Nearby rides and offers, rider join requests, accept or decline (the seat transaction) | `bhorsha/src/modules/sharing/join-requests.controller.ts`, `bhorsha/src/modules/sharing/join-requests.service.ts` |
| RouteOffersService | Driver publishes a route offer with free seats, reads it back, and withdraws it | `bhorsha/src/modules/sharing/route-offers.service.ts` |
| RideInvitesService | Driver invites a waiting rider going the same way | `bhorsha/src/modules/sharing/ride-invites.service.ts` |
| SharePromptsService | Driver asks the rider of a solo ride to share it | `bhorsha/src/modules/sharing/share-prompts.service.ts` |
| SharedMatchingService | A timed job that matches a waiting shared booking with a running ride or a route offer | `bhorsha/src/modules/sharing/shared-matching.service.ts` |

## Notes for the other modules

- **Identity.** `AuthService` (register, login, password reset), `OtpService` (one-time codes), `SessionsService` (refresh tokens and logout), `LoginLimitsService`, `UsersService` (list, read, edit, deactivate), `EmergencyContactService`, `DriverVerificationService` (verify or reject a driver), `JwtStrategy` (token and session check) and `PasswordService` (bcrypt). The global guards `JwtAuthGuard` and `RolesGuard` are registered here (`bhorsha/src/modules/identity/identity.module.ts`).
- **Fleet.** `DriversService` (profile, online status, location), `VehiclesService` (create, list, update, soft delete), `DriverDocumentsService` (papers and their review), `HeadingHomeService` and `DriverHeartbeatService` (sets silent drivers offline).
- **Pricing.** `PricingService` computes the fare. `FareRulesService` lists the rules, adds a new version for each change, and holds the ceiling check. `SurgeService` measures demand. The travel time comes from the interface in `bhorsha/src/modules/pricing/travel-time.ts`.
- **Dispatch.** `DispatchService` runs the search. Pure functions rank the drivers (`bhorsha/src/modules/dispatch/candidates.ts`) and plan the next offer (`bhorsha/src/modules/dispatch/dispatch-plan.ts`).
- **Flood.** `FloodReportsService`, `ZoneRulesService` and `FloodRouteCheck`. The check uses two interfaces, one for the hazards and one for the route.
- **Realtime.** Three gateways, `RealtimeService` (sends the events), `LocationService` (live positions, in Redis or in memory) and `OpsLiveService`. The module is global.
- **Trust.** `CasesService`, `CaseEvidenceService`, `StrikesService`, `SuspensionsService` and `AppealsService`. They write to the audit log in the same transaction as the change. Shared helpers are in `bhorsha/src/modules/trust/locks.ts` and `bhorsha/src/modules/trust/request-context.ts`.
- **Audit.** `AuditLogsService.record()` takes an entity manager, so it writes in the caller's transaction. The trust module, the password reset, the driver heartbeat and the audit interceptor call it. `RequestLogsService` saves one row for each request.
- **Ledger.** `LedgerService.post()` is the only place that writes a transfer. `PaymentsService` talks to the provider and records the result. `PaymentSweepService` and `PaymentReconciliationService` are timed jobs. `bhorsha/src/modules/ledger/providers/payment-provider.ts` defines the provider interface, with a bKash and a fake version. The module imports no other feature module.
- **Driver app.** `driver-app/src/app/` holds the pages, `driver-app/src/components/` the parts of the screens, `driver-app/src/hooks/` the location updates, the offers and the socket, and `driver-app/src/lib/` everything without React: each API call, the renewal of the login and the texts. The tests are in `driver-app/src/lib/`. The app opens the `/driver` namespace, and it also asks the API every few seconds, so it works without the socket too. Its screens and times are in `driver-app/README.md`.

**Evidence:** `bhorsha/src/app.module.ts`, `bhorsha/src/modules/trips/trips.module.ts`, `bhorsha/src/modules/sharing/sharing.module.ts`, `bhorsha/src/modules/identity/identity.module.ts`, `bhorsha/src/modules/ledger/ledger.module.ts`, `bhorsha/src/modules/realtime/realtime.module.ts`, `bhorsha/src/database/migrations/`, `bhorsha/README.md`, `driver-app/README.md`
