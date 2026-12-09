# Requirements Traceability Matrix

This matrix links each requirement of the Bhorsha backend to its design, its code and its tests. The requirements come from the course-release scope and the endpoint list in the root `README.md` (section 26), the product functional and non-functional requirements in the root `README.md` (sections 6 and 7), and the run and test notes in `bhorsha/README.md`. Some rows are inferred from the code, and the Source column says so. The matrix was traced against commit `261e903` on 2026-12-06 by reading the code and the test files. No test was run. Product requirements that are not in this release are listed under [Gaps](#gaps).

**Status legend:** `Implemented` (the code exists and does what the requirement says) · `Partial` (some of it exists, and the gap is stated in the row) · `Not implemented` (stated but missing in the code) · `Unverified` (reading the code cannot tell whether it works) · `Removed` (dropped, kept for history).

**Verification legend:** a test path in backticks names a test file that really exercises the requirement. `None (no automated test)` means that no test in the repository checks it. The end-to-end files need a running database, and some need a local mail server. They count as automated tests.

## Functional requirements

| ID | Requirement | Source | Design (arc42 / ADR) | Implementation | Verification | Status |
|----|-------------|--------|----------------------|----------------|--------------|--------|
| FR-01 | A rider or driver registers with phone, name and password. A driver also gives a licence number, and the user and the driver profile are created in one transaction | root `README.md` (section 26) | [§5](../02-arc42/05-building-block-view.md), [ADR-0005](../04-adr/0005-jwt-bearer-auth-with-global-guards.md) | `bhorsha/src/modules/identity/auth.service.ts`, `bhorsha/src/modules/identity/auth.controller.ts`, `bhorsha/src/modules/identity/dto/register.dto.ts` | `bhorsha/src/modules/identity/auth.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-02 | A user logs in with phone and password and gets a JWT access token. A deactivated account is refused | root `README.md` (section 26) | [§8](../02-arc42/08-crosscutting-concepts.md), [ADR-0005](../04-adr/0005-jwt-bearer-auth-with-global-guards.md) | `bhorsha/src/modules/identity/auth.service.ts`, `bhorsha/src/modules/identity/jwt.strategy.ts` | `bhorsha/src/modules/identity/auth.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-03 | Every protected route checks the token and the role. Ownership is checked in the service | root `README.md` (section 26, minimum requirements) | [§8](../02-arc42/08-crosscutting-concepts.md), [ADR-0005](../04-adr/0005-jwt-bearer-auth-with-global-guards.md) | `bhorsha/src/common/guards/jwt-auth.guard.ts`, `bhorsha/src/common/guards/roles.guard.ts`, `bhorsha/src/modules/identity/identity.module.ts` | `bhorsha/src/common/guards/jwt-auth.guard.spec.ts`, `bhorsha/src/common/guards/roles.guard.spec.ts` | Implemented |
| FR-04 | An admin lists, reads, creates staff accounts, edits and deactivates users | root `README.md` (section 26, planned endpoints) | [§5](../02-arc42/05-building-block-view.md) | `bhorsha/src/modules/identity/users.controller.ts`, `bhorsha/src/modules/identity/users.service.ts` | `bhorsha/src/modules/identity/users.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-05 | An admin lists drivers and approves or rejects each one. A rejected driver cannot go online | root `README.md` (section 26) | [§5](../02-arc42/05-building-block-view.md) | `bhorsha/src/modules/identity/driver-verification.service.ts`, `bhorsha/src/modules/identity/driver-verification.controller.ts`, `bhorsha/src/modules/fleet/drivers.service.ts` | `bhorsha/src/modules/identity/driver-verification.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-06 | An admin reads and changes the fare rule for each vehicle type. A rate above the legal ceiling is refused with 409 | root `README.md` (section 26) | [ADR-0006](../04-adr/0006-money-in-integer-paisa.md), [§4](../02-arc42/04-solution-strategy.md) | `bhorsha/src/modules/pricing/fare-rules.service.ts`, `bhorsha/src/modules/pricing/fare-rules.controller.ts` | `bhorsha/src/modules/pricing/fare-rules.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-07 | A rider gets a fare quote before booking. Nothing is stored | root `README.md` (section 26) | [ADR-0006](../04-adr/0006-money-in-integer-paisa.md), [§6](../02-arc42/06-runtime-view.md) | `bhorsha/src/modules/pricing/pricing.service.ts`, `bhorsha/src/modules/trips/rides.service.ts` | `bhorsha/src/modules/pricing/pricing.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-08 | A rider books a solo or shared ride. The fare is locked at booking and a pickup PIN is issued | root `README.md` (section 26) | [ADR-0006](../04-adr/0006-money-in-integer-paisa.md), [§5](../02-arc42/05-building-block-view.md) | `bhorsha/src/modules/trips/rides.service.ts`, `bhorsha/src/modules/trips/dto/create-ride.dto.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-09 | A driver goes online or offline and posts the current location. Only a verified driver can go online | root `README.md` (section 26) | [§5](../02-arc42/05-building-block-view.md) | `bhorsha/src/modules/fleet/drivers.service.ts`, `bhorsha/src/modules/fleet/drivers.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-10 | A driver adds, lists, updates and soft-deletes vehicles. Seats come from the vehicle type | root `README.md` (section 26) | [§5](../02-arc42/05-building-block-view.md) | `bhorsha/src/modules/fleet/vehicles.service.ts`, `bhorsha/src/modules/fleet/vehicles.controller.ts`, `bhorsha/src/modules/fleet/vehicle-type.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-11 | A driver lists open ride requests within 3 km and accepts one. The first accept wins and the others get 409 | root `README.md` (section 26, objectives 1 and 2) | [ADR-0004](../04-adr/0004-row-locks-for-seat-and-ride-accept.md), [§6](../02-arc42/06-runtime-view.md) | `bhorsha/src/modules/trips/driver-rides.service.ts`, `bhorsha/src/modules/trips/driver-rides.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` (sequential check only) | Implemented |
| FR-12 | A driver marks arrival, picks up each passenger with the PIN, and drops off. An out-of-order step returns 409 | root `README.md` (section 26, objective 3) | [ADR-0004](../04-adr/0004-row-locks-for-seat-and-ride-accept.md) | `bhorsha/src/modules/trips/driver-rides.service.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-13 | A driver publishes a going-this-way route offer with free seats, and withdraws it | root `README.md` (section 26) | [§5](../02-arc42/05-building-block-view.md) | `bhorsha/src/modules/sharing/route-offers.service.ts`, `bhorsha/src/modules/sharing/route-offers.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-14 | A driver invites a waiting rider who is going the same way. The rider accepts or declines | root `README.md` (section 26, objective 1) | [§6](../02-arc42/06-runtime-view.md) | `bhorsha/src/modules/sharing/ride-invites.service.ts`, `bhorsha/src/modules/sharing/ride-invites.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-15 | A rider asks to join a shared ride or a route offer. The other party accepts, and the seat transaction adds the rider. A seat is never oversold | root `README.md` (section 26, objective 1) | [ADR-0004](../04-adr/0004-row-locks-for-seat-and-ride-accept.md), [§6](../02-arc42/06-runtime-view.md), [C4 L3](../03-c4-model/03-component.md) | `bhorsha/src/modules/sharing/join-requests.service.ts`, `bhorsha/src/modules/sharing/join-requests.controller.ts` | `bhorsha/test/seat-concurrency-50.e2e-spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-16 | A rider cancels their own seat. A driver cancels the whole ride. A ride with passengers on board cannot be cancelled by the driver | root `README.md` (section 26, planned endpoints) | [§6](../02-arc42/06-runtime-view.md) | `bhorsha/src/modules/trips/rides.service.ts`, `bhorsha/src/modules/trips/rides.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-17 | A rider lists their own rides. Admins and support officers list all rides and read one ride | root `README.md` (section 26) | [§5](../02-arc42/05-building-block-view.md) | `bhorsha/src/modules/trips/rides.service.ts`, `bhorsha/src/modules/trips/rides.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-18 | A rider and a driver rate each other after a trip ends. Each person rates once per direction | root `README.md` (section 26) | [§5](../02-arc42/05-building-block-view.md) | `bhorsha/src/modules/trips/ratings.service.ts`, `bhorsha/src/modules/trips/ratings.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-19 | A rider or driver raises an SOS on a ride, or a general SOS. The alert is emailed to the safety inbox. If the email cannot be sent, the caller gets 503 | root `README.md` (section 26, "SOS by email") | [§6](../02-arc42/06-runtime-view.md), [C4 L3](../03-c4-model/03-component.md) | `bhorsha/src/modules/safety/safety.service.ts`, `bhorsha/src/modules/safety/safety.controller.ts`, `bhorsha/src/modules/notify/notify.service.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` (needs a local mail server) | Implemented |
| FR-20 | A user reports a case (overcharge, safety, conduct or other). Support officers assign, review, uphold or dismiss it, and the reporter can withdraw it | root `README.md` (section 26) | [§5](../02-arc42/05-building-block-view.md) | `bhorsha/src/modules/trust/cases.service.ts`, `bhorsha/src/modules/trust/cases.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-21 | Support officers issue, edit, revoke and list strikes. A strike expires after 90 days | root `README.md` (section 26) | [§5](../02-arc42/05-building-block-view.md) | `bhorsha/src/modules/trust/strikes.service.ts`, `bhorsha/src/modules/trust/strikes.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-22 | A struck user appeals a strike once. Another officer decides. The officer who issued the strike cannot decide it | root `README.md` (section 26, objective 4) | [§6](../02-arc42/06-runtime-view.md), [§8](../02-arc42/08-crosscutting-concepts.md) | `bhorsha/src/modules/trust/appeals.service.ts`, `bhorsha/src/modules/trust/appeals.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-23 | Every create, update and delete is written to the audit log | root `README.md` (section 26, objective 5 and bonus items) | [§8](../02-arc42/08-crosscutting-concepts.md) | `bhorsha/src/modules/audit/audit-logs.service.ts`, `bhorsha/src/modules/trust/cases.service.ts`, `bhorsha/src/modules/trust/strikes.service.ts`, `bhorsha/src/modules/trust/appeals.service.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Partial |
| FR-24 | Support officers and admins read the audit log, filtered by user, entity and date | root `README.md` (section 26) | [§8](../02-arc42/08-crosscutting-concepts.md) | `bhorsha/src/modules/audit/audit-logs.controller.ts`, `bhorsha/src/modules/audit/audit-logs.service.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-25 | A new phone is verified with a one-time code at sign-up | root `README.md` (section 6, FR-ID-1; section 26 lists it as future work) | [§5](../02-arc42/05-building-block-view.md) | None in the code | None (no automated test) | Not implemented |
| FR-26 | A rider's join request expires after `RIDER_REQUEST_TTL_SECONDS` (12 seconds by default). An expired request cannot be accepted, and the accept returns 409 | `bhorsha/README.md`, `bhorsha/.env.example` | [§6](../02-arc42/06-runtime-view.md), [§7](../02-arc42/07-deployment-view.md) | `bhorsha/src/modules/sharing/join-requests.service.ts` | None (no automated test) | Implemented |
| FR-27 | A booking issues a random four-digit pickup PIN. The PIN is shown only to the rider who owns the seat, and the driver must enter it at pickup. A wrong PIN is refused with 400 | Inferred from code | [§8](../02-arc42/08-crosscutting-concepts.md), [§6](../02-arc42/06-runtime-view.md) | `bhorsha/src/modules/trips/trip-views.ts`, `bhorsha/src/modules/trips/rides.service.ts`, `bhorsha/src/modules/trips/driver-rides.service.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` (PIN format and visibility; a wrong PIN is not tested) | Implemented |

## Non-functional requirements

| ID | Requirement | Source | Design (arc42 / ADR) | Implementation | Verification | Status |
|----|-------------|--------|----------------------|----------------|--------------|--------|
| NFR-01 | Money is stored as whole paisa. Tk appears only at the API edge | root `README.md` (section 7, NFR-11) | [ADR-0006](../04-adr/0006-money-in-integer-paisa.md) | `bhorsha/src/common/money.ts`, `bhorsha/src/modules/pricing/pricing.service.ts` | `bhorsha/src/modules/pricing/pricing.service.spec.ts` | Implemented |
| NFR-02 | No oversold seat: 50 parallel requests for the last seat give exactly one winner | root `README.md` (section 7, NFR-03) | [ADR-0004](../04-adr/0004-row-locks-for-seat-and-ride-accept.md) | `bhorsha/src/modules/sharing/join-requests.service.ts`, `bhorsha/src/modules/trips/rides.service.ts` | `bhorsha/test/seat-concurrency-50.e2e-spec.ts` | Implemented |
| NFR-03 | No double assignment: exactly one driver wins a ride request under parallel accepts | root `README.md` (section 7, NFR-03) | [ADR-0004](../04-adr/0004-row-locks-for-seat-and-ride-accept.md) | `bhorsha/src/modules/trips/driver-rides.service.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` (sequential accept only) | Partial |
| NFR-04 | Passwords are hashed with bcrypt, cost 12 by default, and the hash is never returned | root `README.md` (section 7, NFR-07) | [§8](../02-arc42/08-crosscutting-concepts.md) | `bhorsha/src/modules/identity/password.service.ts`, `bhorsha/src/modules/identity/user-response.ts`, `bhorsha/src/modules/identity/entities/user.entity.ts` | `bhorsha/src/modules/identity/auth.service.spec.ts`, `bhorsha/src/modules/identity/users.service.spec.ts` | Implemented |
| NFR-05 | Every request body is checked by a DTO. Unknown fields are refused with 400 | root `README.md` (section 7, NFR-14) | [§8](../02-arc42/08-crosscutting-concepts.md), [ADR-0002](../04-adr/0002-nestjs-modular-monolith.md) | `bhorsha/src/app.setup.ts`, `bhorsha/src/common/filters/validation-exception.factory.ts`, `bhorsha/src/common/input.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Partial |
| NFR-06 | Every error has one shape. A 500 never shows a stack trace | root `README.md` (section 7, NFR-14) | [§8](../02-arc42/08-crosscutting-concepts.md), [ADR-0007](../04-adr/0007-one-response-envelope-and-error-shape.md) | `bhorsha/src/common/filters/all-exceptions.filter.ts`, `bhorsha/src/common/filters/database-error.map.ts` | `bhorsha/src/common/filters/all-exceptions.filter.spec.ts` | Implemented |
| NFR-07 | Access tokens last 15 minutes by default | root `README.md` (section 7, NFR-07) | [ADR-0005](../04-adr/0005-jwt-bearer-auth-with-global-guards.md) | `bhorsha/src/modules/identity/identity.module.ts` | `bhorsha/src/common/guards/jwt-auth.guard.spec.ts` (checks the expired-token message, not the lifetime) | Implemented |
| NFR-08 | Rate limits on login, OTP and SOS | root `README.md` (section 7, NFR-07) | [§11](../02-arc42/11-risks-and-technical-debt.md) | None in the code | None (no automated test) | Not implemented |
| NFR-09 | A request id follows each request, with traces, metrics and logs | root `README.md` (section 7, NFR-09; `bhorsha/README.md`, bonus items) | [§8](../02-arc42/08-crosscutting-concepts.md) | `bhorsha/src/common/filters/all-exceptions.filter.ts` (makes an id for each error only) | None (no automated test) | Partial |
| NFR-10 | Swagger documents every route at `/api/docs` | root `README.md` (section 26, bonus items) | [§8](../02-arc42/08-crosscutting-concepts.md) | `bhorsha/src/main.ts`, `bhorsha/src/common/decorators/public.decorator.ts` | None (no automated test) | Implemented |
| NFR-11 | Schema changes go through migrations, and the app never changes the schema | root `README.md` (section 26, bonus items) | [ADR-0003](../04-adr/0003-postgresql-typeorm-schema-from-image.md) | `bhorsha/src/app.module.ts` (`synchronize` is off) | None (no automated test) | Partial |
| NFR-12 | The database enforces the key rules: seat counts, ride and passenger state, the fare ceiling, the appeal rule and an append-only audit log | root `README.md` (section 7, NFR-03 and NFR-04); `bhorsha/doc/databaseSQL.md` | [ADR-0003](../04-adr/0003-postgresql-typeorm-schema-from-image.md), [ADR-0004](../04-adr/0004-row-locks-for-seat-and-ride-accept.md) | None in this repository. The rules are in the schema of the database image | None (no automated test) | Unverified |
| NFR-13 | Quote p95 under 300 ms and booking p95 under 500 ms | root `README.md` (section 7, NFR-01) | [§10](../02-arc42/10-quality-requirements.md) | `bhorsha/src/modules/trips/rides.service.ts`, `bhorsha/src/modules/pricing/pricing.service.ts` | None (no load test for quotes or booking) | Unverified |
| NFR-14 | Required settings are checked at start-up, and the app does not start without them | root `README.md` (section 26, bonus items: Env) | [§8](../02-arc42/08-crosscutting-concepts.md) | `bhorsha/src/config/env.validation.ts`, `bhorsha/src/modules/identity/identity.module.ts` | None (no automated test) | Implemented |
| NFR-15 | Every success response has one envelope with `success`, `message`, `data` and `meta` | Inferred from code | [ADR-0007](../04-adr/0007-one-response-envelope-and-error-shape.md), [§8](../02-arc42/08-crosscutting-concepts.md) | `bhorsha/src/common/interceptors/transform.interceptor.ts`, `bhorsha/src/app.setup.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` (indirect: the test helper reads `data` from each response) | Implemented |

## Coverage summary

| Measure | Count |
|---------|-------|
| Functional requirements (FR) | 27 |
| Non-functional requirements (NFR) | 15 |
| Total requirements | 42 |
| With an automated test (FR and NFR) | 33 (25 FR and 8 NFR) |
| With no automated test | 9 (FR-25, FR-26, NFR-08 to NFR-14) |
| Implemented / Partial / Not implemented / Unverified / Removed | 33 / 5 / 2 / 2 / 0 |

The counts come from reading the rows above. The tests were not run.

## Gaps

**Requirements without an automated test**

- FR-25 phone verification: not built.
- FR-26 join request expiry: built, with no test.
- NFR-08 rate limits: not built.
- NFR-09 request id and tracing: partly built, with no test.
- NFR-10 Swagger: built, but no test checks the document.
- NFR-11 migrations: the repository has none.
- NFR-12 database rules: the schema is outside this repository. The database kit has its own tests, described in `bhorsha/doc/databaseSQL.md` (section 13). This repository does not run them, so they are not counted.
- NFR-13 performance targets: not measured.
- NFR-14 start-up checks: built, with no unit test for `validateEnv`.

**Partial requirements**

- FR-23 audit log: only cases, strikes and appeals are logged.
- NFR-03 driver accept: no parallel test for driver accepts.
- NFR-05 DTO validation: trust and audit bodies are not checked by DTOs.
- NFR-09 request id: no request-id middleware and no tracing.
- NFR-11 migrations: `synchronize` is off, but no migration files exist.

**Documented features missing from the code** (from the root README, outside the course scope in section 26, or listed as future work there)

- Phone OTP and password reset (root `README.md`, sections 6 and 18).
- Driver document upload and admin review of documents (root `README.md`, FR-DR-1).
- Refresh tokens and device sessions (root `README.md`, section 18).
- Automatic suspension after three active strikes (root `README.md`, ADR-018). The code has no strike count.
- Redis for live location and queues, Socket.IO, push notifications.
- Payments, the ledger and idempotency keys (`bhorsha/src/modules/ledger/`, `bhorsha/src/common/idempotency/`). The module is not imported in the app.
- Breakdown handover, evidence PDFs, and waterlogging reports.
- The request-id middleware and the logging middleware named in `bhorsha/README.md`.

**Tests that do not test anything yet**

- `bhorsha/test/payments.e2e-spec.ts`, `bhorsha/test/payment-concurrency-50.e2e-spec.ts`, `bhorsha/src/modules/ledger/payments.service.spec.ts` and `bhorsha/src/modules/ledger/ledger.service.spec.ts` contain only placeholder cases. They are not counted above.
- `bhorsha/test/rider-lifecycle.e2e-spec.ts` was out of date (14 failing tests) and has been removed (S2). None of its rows were counted as verification for any requirement here.

**New in this version:** FR-26, FR-27 and NFR-15 were added. They describe behaviour that the earlier matrix did not list. No ID was renumbered or reused.
