# C4 Level 3: Component, API Server

This diagram zooms into the API server. The NestJS modules are the components. The database and the SMTP server are shown only for context. The diagram is for developers. The API server is the only container with internal structure, so it is the only section here.

## API Server

```mermaid
flowchart TB
    subgraph apiBoundary ["API Server [Container: NestJS 12]"]
        common["<b>Common</b><br/>[Component: NestJS guards, filters, interceptors]<br/>Global JWT and role guards, the error filter, the response envelope, money and transaction helpers"]
        identity["<b>Identity</b><br/>[Component: NestJS module]<br/>Sign-up, login, JWT strategy, users, driver verification"]
        fleet["<b>Fleet</b><br/>[Component: NestJS module]<br/>Driver profile, online status and location, vehicles"]
        pricing["<b>Pricing</b><br/>[Component: NestJS module]<br/>Fare rules, fare calculation, legal ceiling"]
        trips["<b>Trips</b><br/>[Component: NestJS module]<br/>Booking, driver actions, pickup PIN, ratings"]
        sharing["<b>Sharing</b><br/>[Component: NestJS module]<br/>Route offers, invites, join requests, seat transaction"]
        safety["<b>Safety</b><br/>[Component: NestJS module]<br/>SOS alerts for a ride or in general"]
        notify["<b>Notify</b><br/>[Component: NestJS module]<br/>Sends one email over SMTP"]
        trust["<b>Trust</b><br/>[Component: NestJS module]<br/>Support cases, strikes, appeals"]
        audit["<b>Audit</b><br/>[Component: NestJS module]<br/>Append-only audit log and its read routes"]
        ledger["<b>Ledger (planned)</b><br/>[Component: NestJS module]<br/>Payments skeleton. Not imported by the app"]
    end
    db[("<b>PostgreSQL database</b><br/>[Container: PostgreSQL 16]")]
    smtp["<b>SMTP mail server</b><br/>[External System]"]

    identity -->|"Registers the global guards (APP_GUARD)<br/>[NestJS DI]"| common
    identity -->|"Reads and writes users and driver profiles<br/>[SQL]"| db
    fleet -->|"Reads and writes driver profiles and vehicles<br/>[SQL]"| db
    pricing -->|"Reads fare rules and writes changes<br/>[SQL]"| db
    trips -->|"Locks and writes rides, seats and ratings<br/>[SQL in transactions]"| db
    sharing -->|"Locks offers, join requests and rides in a fixed order<br/>[SQL in transactions]"| db
    trust -->|"Reads and writes cases, strikes and appeals<br/>[SQL]"| db
    audit -->|"Appends audit rows<br/>[SQL]"| db
    trips -->|"Reads driver and vehicle data<br/>[service call]"| fleet
    trips -->|"Calculates the locked fare<br/>[service call]"| pricing
    sharing -->|"Reuses ride and seat helpers<br/>[service call]"| trips
    sharing -->|"Quotes the shared fare<br/>[service call]"| pricing
    safety -->|"Looks up the ride for a ride SOS<br/>[service call]"| trips
    safety -->|"Sends the SOS email<br/>[service call]"| notify
    notify -->|"Sends mail<br/>[SMTP, no TLS]"| smtp
    trust -->|"Writes the audit entry in the same transaction<br/>[service call]"| audit

    classDef c4container fill:#438dd5,stroke:#2e6295,color:#ffffff
    classDef c4component fill:#85bbf0,stroke:#5d82a8,color:#000000
    classDef c4external fill:#999999,stroke:#6b6b6b,color:#ffffff
    class db c4container
    class common,identity,fleet,pricing,trips,sharing,safety,notify,trust,audit,ledger c4component
    class smtp c4external
    style apiBoundary fill:none,stroke:#444444,stroke-dasharray:5 5
    style ledger stroke-dasharray:5 5
```

### Elements

| Element | Type | Technology | Responsibility | Source path |
|---------|------|------------|----------------|-------------|
| Common | Component | NestJS guards, filters, interceptors | `JwtAuthGuard`, `RolesGuard`, `AllExceptionsFilter`, `TransformInterceptor`, decorators, money and transaction helpers | `bhorsha/src/common/` |
| Identity | Component | NestJS module | Register, login, `JwtStrategy`, `PasswordService`, user list and edits, driver verification | `bhorsha/src/modules/identity/` |
| Fleet | Component | NestJS module | `DriversService` (profile, online, location), `VehiclesService` | `bhorsha/src/modules/fleet/` |
| Pricing | Component | NestJS module | `PricingService` (fare), `FareRulesService` (admin rules and ceiling) | `bhorsha/src/modules/pricing/` |
| Trips | Component | NestJS module | `RidesService` (quote, book, cancel), `DriverRidesService` (open list, accept, arrive, pickup, drop-off), `RatingsService` | `bhorsha/src/modules/trips/` |
| Sharing | Component | NestJS module | `JoinRequestsService` (join requests, seat transaction), `RouteOffersService`, `RideInvitesService` | `bhorsha/src/modules/sharing/` |
| Safety | Component | NestJS module | `SafetyService` (SOS email, 503 when not sent) | `bhorsha/src/modules/safety/` |
| Notify | Component | NestJS module | `NotifyService` (one SMTP message, 3 second timeout) | `bhorsha/src/modules/notify/` |
| Trust | Component | NestJS module | `CasesService`, `StrikesService`, `AppealsService` | `bhorsha/src/modules/trust/` |
| Audit | Component | NestJS module | `AuditLogsService.record()` and the list and read routes | `bhorsha/src/modules/audit/` |
| Ledger (planned) | Component | NestJS module (skeleton) | `LedgerService`, `PaymentsService` and providers are empty placeholder classes. The module is not in `AppModule` | `bhorsha/src/modules/ledger/` |

### Relationships

| From | To | Description | Protocol / technology |
|------|----|-------------|-----------------------|
| Identity | Common | Registers the global guards `JwtAuthGuard` and `RolesGuard` | NestJS `APP_GUARD` |
| Identity, Fleet, Pricing, Trips, Sharing, Trust, Audit | PostgreSQL database | Each module writes only its own tables. The seat transaction is the exception (see below) | SQL over TCP |
| Trips | Fleet, Pricing | Driver and vehicle data; fare calculation | Service call |
| Sharing | Trips, Pricing | Seat helpers and ride booking; quoted fare | Service call |
| Safety | Trips, Notify | Looks up the ride; sends the email | Service call |
| Notify | SMTP mail server | Sends mail | SMTP |
| Trust | Audit | Writes an audit row in the caller's transaction | Service call |

The seat transaction in Sharing writes to the Trips tables (`rides`, `ride_passengers`) in one transaction. Lock order is in `bhorsha/doc/databaseSQL.md`, section 9.

The Ledger component has no arrows because nothing imports it. Its entities and providers are placeholders (see [04-code.md](04-code.md)).

**Evidence:** `bhorsha/src/app.module.ts`, `bhorsha/src/modules/identity/identity.module.ts`, `bhorsha/src/modules/trips/trips.module.ts`, `bhorsha/src/modules/sharing/sharing.module.ts`, `bhorsha/src/modules/ledger/ledger.module.ts`, `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/src/modules/safety/safety.service.ts`

## PostgreSQL database

Not applicable for a component diagram: the database is a data store in this repository. Its tables are described in [../02-arc42/08-crosscutting-concepts.md](../02-arc42/08-crosscutting-concepts.md) and in `bhorsha/doc/databaseSQL.md`.
