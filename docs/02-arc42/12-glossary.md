# 12. Glossary

This section defines the domain terms and the technical terms used in the code and in these docs, in alphabetical order. The acronyms used across the docs are at the end of the table.

| Term | Definition |
|---|---|
| Admin | Staff user who verifies drivers, edits fare rules and creates staff accounts. Role `ADMIN` |
| Appeal | A struck user's challenge to a strike. A different officer must decide it |
| Audit log | Append-only record of changes, with the old and new values. Table `audit_logs` |
| Case | A complaint by a user: overcharge, safety, conduct or other. Table `support_cases` |
| Decorator | A marker on a route or a parameter, such as `@Roles()` or `@Public()` |
| Driver | User who drives a vehicle, after registering with a licence number and being verified. Role `DRIVER` |
| DTO | Data transfer class with validation rules for one request body or query |
| Envelope | The JSON wrapper around every success response: `success`, `message`, `data`, `meta` |
| Fare rule | The base fare, rate per km, base distance, share discount and ceiling for one vehicle type. Table `fare_rules` |
| `FOR UPDATE` | SQL row lock. A second transaction that asks for the same row waits |
| Guard | A NestJS class that decides whether a request may continue. Here, `JwtAuthGuard` and `RolesGuard` |
| Idempotency key | A header that makes a repeated request run once. Planned, not active |
| Invite | A join request started by the driver and sent to a waiting rider |
| Join request | A proposal to join a ride or a route offer, sent by a rider or, as an invite, by a driver. It expires |
| Legal ceiling | The highest fare allowed, stored per vehicle type in `fare_rules` and not changed by the app |
| Locked fare | The fare stored when the seat is booked. It does not change afterwards |
| Migration | A versioned schema change file. None are in this repository yet |
| Paisa | The smallest unit: 100 paisa make 1 Tk. Stored as integers |
| Pickup PIN | The four-digit code that the rider shows the driver at pickup. It is shown only to that rider |
| Pricing snapshot | The inputs and the result of a fare, stored with the seat as evidence |
| Query runner | A TypeORM object that holds one database connection and one transaction |
| Quote | The fare shown before booking. Not stored |
| Rating | Stars and a comment that one user gives another after a trip |
| Ride | One trip by one vehicle. Has a status, a driver, seats total and seats free |
| Rider | User who books rides and asks to join shared rides. Role `RIDER` |
| Route offer | A driver's "going this way" route with free seats. It expires |
| Seat (ride passenger) | One rider's place on a ride, with their own stops, PIN and locked fare. Table `ride_passengers` |
| Seat transaction | The database transaction that turns an accepted join request into a seat and takes the seats |
| Seats by vehicle | Passenger seats by vehicle type: bike 1, CNG 2, car 3 (`bhorsha/src/modules/fleet/vehicle-type.ts`) |
| Shared fare | The solo fare minus the share discount for the vehicle type |
| Shared ride | A ride that more than one rider can join. Bikes are never shared |
| Solo fare | The fare for one passenger on their own |
| SOS | An emergency alert sent by email to the safety inbox |
| Staff | Admins and support officers together (`isStaff` in `bhorsha/src/common/guards/auth-user.ts`) |
| Strike | A penalty on a user, from an upheld case. It expires after 90 days |
| Support officer | Staff user who works cases, strikes and appeals. Role `SUPPORT` |
| `synchronize` | The TypeORM setting that would create tables from the entities. Off here |
| Tk | Taka, the currency. The API uses Tk with up to two decimals |
| Vehicle | A driver's bike, car or CNG. Soft-deleted with `deleted_at` |
| `version` | A counter on contested rows. Updates check it, so a stale write fails |
| ADR | Architecture decision record. See [../04-adr/README.md](../04-adr/README.md) |
| arc42 | The 12-section template used for the architecture docs in this folder |
| C4 | The architecture diagram model used in [../03-c4-model/README.md](../03-c4-model/README.md) |
| Mailpit | The local mail catcher. Receives SOS emails in development |
| MADR | Markdown Architectural Decision Records, version 4 (https://adr.github.io/madr/) |
| Neon | The hosted PostgreSQL service used for the free demo |
| Render | The hosting service for the free demo API |
| RTM | Requirements traceability matrix. See [../05-rtm/README.md](../05-rtm/README.md) |
| Swagger | The interactive API documentation, served at `/api/docs` |

**Evidence:** `bhorsha/src/modules/trust/`, `bhorsha/src/modules/trips/`, `bhorsha/src/modules/sharing/`, `bhorsha/src/modules/fleet/vehicle-type.ts`, `bhorsha/src/common/`, `bhorsha/doc/databaseSQL.md`, `bhorsha/README.md`
