# 12. Glossary

This section defines the domain terms and the technical terms used in the code and in these docs, in alphabetical order. The acronyms used across the docs are at the end of the table.

| Term | Definition |
|---|---|
| Access token | The JWT that a client sends with each request. It lasts 15 minutes and names a session |
| Admin | Staff user who verifies drivers, edits fare rules and creates staff accounts. Role `ADMIN` |
| Appeal | A struck user's challenge to a strike. A different officer must decide it |
| Audit log | Append-only record of changes. Support decisions also keep the old values. Table `audit_logs` |
| Breadcrumb | A position of the vehicle, saved every 15 seconds during a trip and deleted after 90 days. Table `ride_breadcrumbs` |
| Business key | The unique name of a money event in the ledger. It stops the same event from being booked twice |
| Case | A complaint by a user: overcharge, safety, conduct or other. Table `support_cases` |
| Commission | The platform's share of a fare, 15% by default. It is locked with the fare |
| Decorator | A marker on a route or a parameter, such as `@Roles()` or `@Public()` |
| Dispatch | The search for a driver: offers to one driver at a time, then to three at once |
| Driver | User who drives a vehicle, after registering with a licence number and being verified. Role `DRIVER` |
| DTO | Data transfer class with validation rules for one request body or query |
| Driver app | The screens of a driver, a static web page in `driver-app/` |
| Dues | What a driver owes the platform: the commission on cash fares. Above a limit the driver cannot go online |
| Envelope | The JSON wrapper around every success response: `success`, `message`, `data`, `meta` |
| Fare rule | The base fare, rate per km and per minute, base distance, share discount and ceiling for one vehicle type. Each change is a new version. Table `fare_rules` |
| Flood report | A report of deep water at a place. People nearby confirm or deny it, and it ends after 3 hours. Table `flood_reports` |
| `FOR UPDATE` | SQL row lock. A second transaction that asks for the same row waits |
| Guard | A NestJS class that decides whether a request may continue. Here, `JwtAuthGuard` and `RolesGuard` |
| Handover | Another driver takes over a ride after a breakdown. Each driver's part of the ride is a row in `ride_legs` |
| Idempotency key | The `Idempotency-Key` header. A repeated request with the same key runs once and gets the first answer |
| Invite | A join request started by the driver and sent to a waiting rider |
| Jam protection | Extra pay from the platform to the driver when a trip takes much longer than predicted |
| Join request | A proposal to join a ride or a route offer, sent by a rider or, as an invite, by a driver. It expires |
| Ledger | The record of who owes whom. Each transfer has lines that sum to zero. Tables `ledger_accounts`, `ledger_transfers` and `ledger_entries` |
| Legal ceiling | The highest fare allowed, stored per vehicle type in `fare_rules` and not changed by the app |
| Locked fare | The fare stored when the seat is booked. It does not change afterwards |
| Migration | A versioned schema change file in `bhorsha/src/database/migrations/` |
| Offer | A ride shown to one driver, who has 12 seconds to accept it. Table `dispatch_attempts` |
| One-time code | A code of 6 digits that proves a phone number at sign-up or for a new password |
| Ops console | The pages for staff in the web app |
| Paisa | The smallest unit: 100 paisa make 1 Tk. Stored as integers |
| Pickup PIN | The four-digit code that the rider shows the driver at pickup. It is shown only to that rider |
| Pricing snapshot | The inputs and the result of a fare, stored with the seat as evidence |
| Query runner | A TypeORM object that holds one database connection and one transaction |
| Quote | The fare shown before booking. Not stored |
| Rating | Stars and a comment that one user gives another after a trip |
| Reconciliation | The nightly comparison of the payments with the payment provider and the ledger |
| Refresh token | A long secret that a client swaps for a new pair of tokens. It works once |
| Request log | One row for each request, without its body. Table `request_logs` |
| Ride | One trip by one vehicle. Has a status, a driver, seats total and seats free |
| Ride credit | Change that a driver could not give. It pays part of the rider's next cash fare |
| Rider | User who books rides and asks to join shared rides. Role `RIDER` |
| Route offer | A driver's "going this way" route with free seats. It expires |
| Seat (ride passenger) | One rider's place on a ride, with their own stops, PIN and locked fare. Table `ride_passengers` |
| Seat transaction | The database transaction that turns an accepted join request into a seat and takes the seats |
| Seats by vehicle | Passenger seats by vehicle type: bike 1, CNG 2, car 3 (`bhorsha/src/modules/fleet/vehicle-type.ts`) |
| Session | One login on one device. Ending it stops its tokens. Table `auth_sessions` |
| Shared fare | The solo fare minus the share discount for the vehicle type |
| Shared ride | A ride that more than one rider can join. Bikes are never shared |
| Solo fare | The fare for one passenger on their own |
| SOS | An emergency alert: an email to the safety inbox, an SMS to the emergency contact and a message to the ops console. Table `sos_events` |
| Staff | Admins and support officers together (`isStaff` in `bhorsha/src/common/guards/auth-user.ts`) |
| Strike | A penalty on a user, from an upheld case. It expires after 90 days |
| Support officer | Staff user who works cases, strikes and appeals. Role `SUPPORT` |
| Surge | A higher fare when many riders and few drivers are near. At most 1.5 times, never above the legal ceiling. Off by default |
| Suspension | A block of 7 days after three active strikes. Table `suspensions` |
| `synchronize` | The TypeORM setting that would create tables from the entities. Off here |
| Tk | Taka, the currency. The API uses Tk with up to two decimals |
| Vehicle | A driver's bike, car or CNG. Soft-deleted with `deleted_at` |
| `version` | A counter on contested rows. Updates check it, so a stale write fails |
| Wave | The last step of a search: three drivers get the offer at once, and the first accept wins |
| Web app | The site for riders and staff, in the separate repository `Bhorsha_Frontend` |
| Zone rule | A ban of vehicle types in an area for a time, set by staff. Table `zone_rules` |
| ADR | Architecture decision record. See [../04-adr/README.md](../04-adr/README.md) |
| arc42 | The 12-section template used for the architecture docs in this folder |
| bKash | The mobile payment service in Bangladesh that riders can pay with |
| C4 | The architecture diagram model used in [../03-c4-model/README.md](../03-c4-model/README.md) |
| Mailpit | The local mail catcher. Receives all emails in development |
| MADR | Markdown Architectural Decision Records, version 4 (https://adr.github.io/madr/) |
| Neon | The hosted PostgreSQL service used for the free demo |
| Redis | An optional in-memory store for live positions, socket tickets and socket events |
| Render | The hosting service for the free demo API |
| Resend | The email service that the hosted demo uses through HTTP |
| RTM | Requirements traceability matrix. See [../05-rtm/README.md](../05-rtm/README.md) |
| Socket.IO | The library for live events between the API and the apps |
| Swagger | The interactive API documentation, served at `/api/docs` |

**Evidence:** `bhorsha/src/modules/trust/`, `bhorsha/src/modules/trips/`, `bhorsha/src/modules/sharing/`, `bhorsha/src/modules/ledger/`, `bhorsha/src/modules/dispatch/`, `bhorsha/src/modules/flood/`, `bhorsha/src/modules/fleet/vehicle-type.ts`, `bhorsha/src/common/`, `bhorsha/doc/databaseSQL.md`, `bhorsha/README.md`
