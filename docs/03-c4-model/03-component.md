# C4 Level 3: Component, API Server

These two diagrams zoom into the API server. The NestJS modules are the components. The data stores and the external systems are shown only for context. The diagrams are for developers. All modules except Notify read and write the PostgreSQL database, but each diagram draws only one of these arrows. The parts of the driver app are listed in [arc42 §5](../02-arc42/05-building-block-view.md).

## API Server

### Rides, sharing and money

```mermaid
flowchart TB
    subgraph ridesBoundary ["API Server [Container: NestJS 12], first part"]
        sharing["<b>Sharing</b><br/>[Component: NestJS module]<br/>Route offers, invites, join requests, seat transaction, automatic matching"]
        trips["<b>Trips</b><br/>[Component: NestJS module]<br/>Booking, driver actions, pickup PIN, handover, chat, ratings"]
        dispatch["<b>Dispatch</b><br/>[Component: NestJS module]<br/>Ranks drivers and offers them a ride"]
        fleet["<b>Fleet</b><br/>[Component: NestJS module]<br/>Driver profile, online status, location, vehicles, papers"]
        pricing["<b>Pricing</b><br/>[Component: NestJS module]<br/>Fare rules, fare calculation, legal ceiling, surge"]
        flood["<b>Flood</b><br/>[Component: NestJS module]<br/>Flood reports, zone rules, check of a route"]
        ledger["<b>Ledger</b><br/>[Component: NestJS module]<br/>Double-entry ledger, payments, refunds, dues"]
        realtime["<b>Realtime</b><br/>[Component: NestJS module]<br/>Socket.IO namespaces, live positions"]
    end
    db[("<b>PostgreSQL database</b><br/>[Container: PostgreSQL 16]")]
    redis[("<b>Redis</b><br/>[Container: Redis, optional]")]
    pay["<b>Payment provider</b><br/>[External System]"]

    sharing -->|"Locks rides, adds and frees seats<br/>[service call]"| trips
    sharing -->|"Quotes the shared fare<br/>[service call]"| pricing
    sharing -->|"Checks the route<br/>[service call]"| flood
    trips -->|"Checks the route<br/>[service call]"| flood
    trips -->|"Calculates the locked fare<br/>[service call]"| pricing
    trips -->|"Reads driver and vehicle data<br/>[service call]"| fleet
    trips -->|"Starts and ends a search, claims an offer<br/>[service call]"| dispatch
    trips -->|"Books fares and fees in its own transaction<br/>[service call]"| ledger
    dispatch -->|"Checks the dues limit<br/>[service call]"| ledger
    dispatch -->|"Finds nearby drivers, sends offers<br/>[service call]"| realtime
    fleet -->|"Checks the dues limit<br/>[service call]"| ledger
    fleet -->|"Reports each position<br/>[service call]"| realtime
    trips -->|"Announces each change of a ride<br/>[service call]"| realtime
    sharing -->|"Announces join requests<br/>[service call]"| realtime
    ledger -->|"Creates, completes, checks and refunds payments<br/>[HTTPS]"| pay
    realtime -->|"Shares positions, tickets and events<br/>[Redis protocol]"| redis
    ledger -->|"Adds transfers, changes payments<br/>[SQL over TCP]"| db

    classDef c4container fill:#438dd5,stroke:#2e6295,color:#ffffff
    classDef c4component fill:#85bbf0,stroke:#5d82a8,color:#000000
    classDef c4external fill:#999999,stroke:#6b6b6b,color:#ffffff
    class db,redis c4container
    class sharing,trips,dispatch,fleet,pricing,flood,ledger,realtime c4component
    class pay c4external
    style ridesBoundary fill:none,stroke:#444444,stroke-dasharray:5 5
    style redis stroke-dasharray:5 5
```

### Accounts, safety and support

Trips and Realtime are drawn again, because these modules use them.

```mermaid
flowchart TB
    subgraph supportBoundary ["API Server [Container: NestJS 12], second part"]
        identity["<b>Identity</b><br/>[Component: NestJS module]<br/>Sign-up, login, sessions, one-time codes, users, driver verification"]
        common["<b>Common</b><br/>[Component: NestJS guards, filters, interceptors]<br/>Global guards, error filter, response envelope, limits, idempotency keys, timed jobs, money helpers"]
        safety["<b>Safety</b><br/>[Component: NestJS module]<br/>SOS alerts, tracking link, list for staff"]
        trust["<b>Trust</b><br/>[Component: NestJS module]<br/>Cases with evidence, strikes, suspensions, appeals"]
        trips["<b>Trips</b><br/>[Component: NestJS module]"]
        realtime["<b>Realtime</b><br/>[Component: NestJS module]"]
        notify["<b>Notify</b><br/>[Component: NestJS module]<br/>Sends emails, holds the SMS provider"]
        audit["<b>Audit</b><br/>[Component: NestJS module]<br/>Append-only audit log and request log"]
    end
    db[("<b>PostgreSQL database</b><br/>[Container: PostgreSQL 16]")]
    mail["<b>Email service</b><br/>[External System]"]

    identity -->|"Registers the global guards (APP_GUARD)<br/>[NestJS DI]"| common
    identity -->|"Sends codes and the welcome email<br/>[service call]"| notify
    identity -->|"Records a password reset<br/>[service call]"| audit
    common -->|"Adds a row for each route marked @Audit()<br/>[interceptor]"| audit
    realtime -->|"Checks the token and the session of a socket<br/>[service call]"| identity
    safety -->|"Looks up the ride of an SOS<br/>[service call]"| trips
    safety -->|"Alerts the ops console<br/>[service call]"| realtime
    safety -->|"Sends the SOS email and the SMS<br/>[service call]"| notify
    trust -->|"Sends the suspension email<br/>[service call]"| notify
    trust -->|"Takes a suspended driver off the live map<br/>[service call]"| realtime
    trust -->|"Writes the audit entry in the same transaction<br/>[service call]"| audit
    notify -->|"Sends mail<br/>[SMTP or HTTPS]"| mail
    audit -->|"Adds rows to both logs<br/>[SQL over TCP]"| db

    classDef c4container fill:#438dd5,stroke:#2e6295,color:#ffffff
    classDef c4component fill:#85bbf0,stroke:#5d82a8,color:#000000
    classDef c4external fill:#999999,stroke:#6b6b6b,color:#ffffff
    class db c4container
    class identity,common,safety,trust,trips,realtime,notify,audit c4component
    class mail c4external
    style supportBoundary fill:none,stroke:#444444,stroke-dasharray:5 5
```

### Elements

| Element | Type | Technology | Responsibility | Source path |
|---------|------|------------|----------------|-------------|
| Common | Component | NestJS guards, filters, interceptors | `JwtAuthGuard`, `RolesGuard`, `AllExceptionsFilter`, `TransformInterceptor`, `AuditInterceptor`, `IdempotencyInterceptor`, `RateLimiter`, `IntervalJob`, decorators, money and transaction helpers | `bhorsha/src/common/` |
| Identity | Component | NestJS module | `AuthService`, `SessionsService`, `OtpService`, `LoginLimitsService`, `JwtStrategy`, `PasswordService`, user list and edits, driver verification | `bhorsha/src/modules/identity/` |
| Fleet | Component | NestJS module | `DriversService` (profile, online, location), `VehiclesService`, `DriverDocumentsService`, `HeadingHomeService`, `DriverHeartbeatService` | `bhorsha/src/modules/fleet/` |
| Pricing | Component | NestJS module | `PricingService` (fare), `FareRulesService` (admin rules and ceiling), `SurgeService` | `bhorsha/src/modules/pricing/` |
| Flood | Component | NestJS module | `FloodReportsService`, `ZoneRulesService`, `FloodRouteCheck` | `bhorsha/src/modules/flood/` |
| Dispatch | Component | NestJS module | `DispatchService` (search, offers, list for staff) | `bhorsha/src/modules/dispatch/` |
| Trips | Component | NestJS module | `RidesService` (quote, book, cancel), `DriverRidesService` (offers, accept, arrive, pickup, drop-off), `HandoverService`, `RideChatService`, `RatingsService` | `bhorsha/src/modules/trips/` |
| Sharing | Component | NestJS module | `JoinRequestsService` (join requests, seat transaction), `RouteOffersService`, `RideInvitesService`, `SharePromptsService`, `SharedMatchingService` | `bhorsha/src/modules/sharing/` |
| Ledger | Component | NestJS module | `LedgerService` (the only writer of transfers), `PaymentsService`, `PaymentSweepService`, `PaymentReconciliationService`, the bKash and the fake provider | `bhorsha/src/modules/ledger/` |
| Realtime | Component | NestJS module, Socket.IO | Three gateways, `RealtimeService` (sends events), `LocationService` (live positions in Redis or in memory), `OpsLiveService` | `bhorsha/src/modules/realtime/` |
| Safety | Component | NestJS module | `SafetyService` (stores the SOS, email, SMS, tracking link, 503 when nothing was sent) | `bhorsha/src/modules/safety/` |
| Notify | Component | NestJS module | `NotifyService` (email over SMTP or Resend, 10 second limit), `SmsProvider` with one provider, `console` | `bhorsha/src/modules/notify/` |
| Trust | Component | NestJS module | `CasesService`, `CaseEvidenceService`, `StrikesService`, `SuspensionsService`, `AppealsService` | `bhorsha/src/modules/trust/` |
| Audit | Component | NestJS module | `AuditLogsService.record()`, `RequestLogsService`, and their list and read routes | `bhorsha/src/modules/audit/` |

### Relationships

| From | To | Description | Protocol / technology |
|------|----|-------------|-----------------------|
| Identity | Common | Registers the global guards `JwtAuthGuard` and `RolesGuard` | NestJS `APP_GUARD` |
| Common | Audit | `AuditInterceptor` writes a row after each route marked `@Audit()` | NestJS interceptor |
| All modules except Notify | PostgreSQL database | Each module should write only its own tables. Five modules also write a table of another module ([R29](../02-arc42/11-risks-and-technical-debt.md)) | SQL over TCP |
| Trips | Fleet, Pricing, Flood, Dispatch, Ledger, Notify, Realtime | Driver and vehicle data, fare, check of the route, search for a driver, booking of fares and fees, receipt email, live events | Service call |
| Sharing | Trips, Pricing, Flood, Fleet, Realtime | Seat helpers and ride booking, quoted fare, check of the route, driver profile, live events | Service call |
| Dispatch | Ledger, Fleet, Realtime | Dues limit, driver profile, nearby drivers and offers | Service call |
| Fleet | Ledger, Audit, Realtime | Dues limit, row for a driver set offline, positions | Service call |
| Ledger | Payment provider | Creates, completes, checks and refunds payments | HTTPS |
| Safety | Trips, Notify, Realtime | Looks up the ride, sends the email and the SMS, alerts the ops console | Service call |
| Trust | Audit, Notify, Realtime | Writes an audit row in the caller's transaction, sends the suspension email, takes the driver off the map | Service call |
| Identity | Notify, Audit | Codes and welcome email, row for a password reset | Service call |
| Realtime | Identity, Redis | Checks a socket, shares live state between processes | Service call, Redis protocol |
| Notify | Email service | Sends mail | SMTP or HTTPS |

The seat transaction runs in one database transaction over two modules: Sharing locks and writes the join request, and Trips writes `rides` and `ride_passengers`. The lock order is in `bhorsha/doc/databaseSQL.md`, section 9.

**Evidence:** `bhorsha/src/app.module.ts`, `bhorsha/src/modules/identity/identity.module.ts`, `bhorsha/src/modules/trips/trips.module.ts`, `bhorsha/src/modules/sharing/sharing.module.ts`, `bhorsha/src/modules/dispatch/dispatch.module.ts`, `bhorsha/src/modules/ledger/ledger.module.ts`, `bhorsha/src/modules/realtime/realtime.module.ts`, `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/src/modules/safety/safety.service.ts`, `bhorsha/src/modules/trust/suspensions.service.ts`

## PostgreSQL database

Not applicable for a component diagram: the database is a data store in this repository. Its base tables are described in [../02-arc42/08-crosscutting-concepts.md](../02-arc42/08-crosscutting-concepts.md) and in `bhorsha/doc/databaseSQL.md`, and the newer ones in the comments of `bhorsha/src/database/migrations/`.
