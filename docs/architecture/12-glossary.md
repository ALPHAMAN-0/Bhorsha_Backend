# 12. Glossary

## Domain terms

| Term | Meaning in this code |
|---|---|
| Rider | User who books rides and asks to join shared rides. Role `RIDER` |
| Driver | User who drives a vehicle, after registering with a licence number and being verified. Role `DRIVER` |
| Admin | Staff user who verifies drivers, edits fare rules and creates staff accounts. Role `ADMIN` |
| Support officer | Staff user who works cases, strikes and appeals. Role `SUPPORT` |
| Staff | Admins and support officers together (`isStaff` in `bhorsha/src/common/guards/auth-user.ts`) |
| Vehicle | A driver's bike, car or CNG. Soft-deleted with `deleted_at` |
| Seats | Passenger seats by vehicle type: bike 1, CNG 2, car 3 (`bhorsha/src/modules/fleet/vehicle-type.ts`) |
| Ride | One trip by one vehicle. Has a status, a driver, seats total and seats free |
| Shared ride | A ride that more than one rider can join. Bikes are never shared |
| Seat (ride passenger) | One rider's place on a ride, with their own stops, PIN and locked fare. Table `ride_passengers` |
| Pickup PIN | Four-digit code the rider shows the driver at pickup. Shown only to that rider |
| Route offer | A driver's "going this way" route with free seats. Expires |
| Join request | A proposal to join a ride or a route offer. Sent by a rider, or by a driver as an invite. Expires |
| Invite | A join request started by the driver, sent to a waiting rider |
| Seat transaction | The database transaction that turns an accepted join request into a seat and takes the seats |
| Locked fare | The fare stored when the seat is booked. It does not change afterwards |
| Legal ceiling | The highest fare allowed, stored per vehicle type in `fare_rules` and not changed by the app |
| Solo fare | Fare for one passenger on their own |
| Shared fare | Solo fare minus the share discount for the vehicle type |
| Fare rule | Base fare, rate per km, base distance, share discount and ceiling for one vehicle type |
| Quote | Fare shown before booking. Not stored |
| Pricing snapshot | The inputs and result of a fare, stored with the seat as evidence |
| Case | A complaint by a user: overcharge, safety, conduct or other. Table `support_cases` |
| Strike | A penalty on a user, from a case. Expires after 90 days |
| Appeal | A struck user's challenge to a strike. Must be decided by a different officer |
| Audit log | Append-only record of changes, with old and new values |
| SOS | Emergency alert sent by email to the safety inbox |
| Rating | Stars and comment one user gives another after a trip |

## Technical terms

| Term | Meaning in this code |
|---|---|
| Paisa | Smallest unit. 100 paisa make 1 Tk. Stored as integers |
| Tk | Taka, the currency. The API uses Tk with up to two decimals |
| Envelope | The JSON wrapper around every response: `success`, `message`, `data`, `meta` |
| Guard | NestJS class that decides if a request may continue. Here, `JwtAuthGuard` and `RolesGuard` |
| Decorator | Marker on a route or parameter, such as `@Roles()` or `@Public()` |
| DTO | Data transfer class with validation rules for one request body or query |
| Query runner | TypeORM object that holds one database connection and one transaction |
| `FOR UPDATE` | SQL row lock. A second transaction that asks for the same row waits |
| `version` | Counter on contested rows. Updates check it so a stale write fails |
| `synchronize` | TypeORM setting that would create tables from entities. Off here |
| Migration | Versioned schema change file. None are in this repository yet |
| Idempotency key | Header that makes a repeated request run once. Planned, not active |
| Swagger | Interactive API documentation, served at /api/docs |
| Mailpit | Local mail catcher. Receives SOS emails in development |
| Neon | Hosted PostgreSQL service used for the free demo |
| Render | Hosting service for the free demo API |
| ADR | Architecture decision record. See [../adr/README.md](../adr/README.md) |
| arc42 | Template for architecture documentation used in this folder |
| RTM | Requirements traceability matrix. See [../requirements/traceability-matrix.md](../requirements/traceability-matrix.md) |
