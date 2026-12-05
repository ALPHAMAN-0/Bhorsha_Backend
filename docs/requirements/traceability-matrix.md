# Requirements traceability matrix

This matrix links each requirement of the Bhorsha backend to its design, its code and its tests. It covers the course release in `bhorsha/`. Product requirements that are not in this release are listed in the gaps section.

## 1. Sources and legend

**Where the requirements came from.** The course-release scope and the endpoint list are in the root `README.md`, section 26. The product functional and non-functional requirements are in the root `README.md`, sections 6 and 7. The run and test notes are in `bhorsha/README.md`. Some rows are inferred from the code. They are marked in the Source column.

**Status legend**

| Status | Meaning |
|---|---|
| `Implemented` | The code does what the requirement says, and the verification column names a test or a clear code path |
| `Partial` | Some of the requirement is in the code. The gap is stated in the row |
| `Not implemented` | The requirement is described in the docs but missing in the code |
| `Unverified` | Cannot be checked by reading the code. The row says why |

**Verification legend.** A test path is in backticks. `None (no automated test)` means no test in the repository checks the requirement. The end-to-end files need a running database and are counted as automated tests.

**Design legend.** Links go to the arc42 sections in the architecture folder and to the decisions in the adr folder.

## 2. Functional requirements

| ID | Requirement | Source | Design (arc42 / ADR) | Implementation | Verification | Status |
|----|-------------|--------|----------------------|----------------|--------------|--------|
| FR-01 | A rider or driver registers with phone, name and password. A driver also gives a licence number, and the user and the driver profile are created in one transaction | `README.md` (section 26) | [§5](../architecture/05-building-block-view.md), [ADR-0005](../adr/0005-jwt-bearer-auth-with-global-guards.md) | `bhorsha/src/modules/identity/auth.service.ts`, `bhorsha/src/modules/identity/auth.controller.ts`, `bhorsha/src/modules/identity/dto/register.dto.ts` | `bhorsha/src/modules/identity/auth.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-02 | A user logs in with phone and password and gets a JWT access token | `README.md` (section 26) | [§8](../architecture/08-crosscutting-concepts.md), [ADR-0005](../adr/0005-jwt-bearer-auth-with-global-guards.md) | `bhorsha/src/modules/identity/auth.service.ts`, `bhorsha/src/modules/identity/jwt.strategy.ts` | `bhorsha/src/modules/identity/auth.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-03 | Every protected route checks the token and the role. Ownership is checked in the service | `README.md` (section 26, minimum requirements) | [§8](../architecture/08-crosscutting-concepts.md), [ADR-0005](../adr/0005-jwt-bearer-auth-with-global-guards.md) | `bhorsha/src/common/guards/jwt-auth.guard.ts`, `bhorsha/src/common/guards/roles.guard.ts`, `bhorsha/src/modules/identity/identity.module.ts` | `bhorsha/src/common/guards/jwt-auth.guard.spec.ts`, `bhorsha/src/common/guards/roles.guard.spec.ts` | Implemented |
| FR-04 | An admin lists, reads, creates staff accounts, edits and deactivates users | `README.md` (section 26, planned endpoints) | [§5](../architecture/05-building-block-view.md) | `bhorsha/src/modules/identity/users.controller.ts`, `bhorsha/src/modules/identity/users.service.ts` | `bhorsha/src/modules/identity/users.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-05 | An admin lists drivers and approves or rejects each one. A rejected driver cannot go online | `README.md` (section 26) | [§5](../architecture/05-building-block-view.md) | `bhorsha/src/modules/identity/driver-verification.service.ts`, `bhorsha/src/modules/identity/driver-verification.controller.ts`, `bhorsha/src/modules/fleet/drivers.service.ts` | `bhorsha/src/modules/identity/driver-verification.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-06 | An admin reads and changes the fare rule for each vehicle type. A rate above the legal ceiling is refused with 409 | `README.md` (section 26) | [ADR-0006](../adr/0006-money-in-integer-paisa.md) | `bhorsha/src/modules/pricing/fare-rules.service.ts`, `bhorsha/src/modules/pricing/fare-rules.controller.ts` | `bhorsha/src/modules/pricing/fare-rules.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-07 | A rider gets a fare quote before booking. Nothing is stored | `README.md` (section 26) | [ADR-0006](../adr/0006-money-in-integer-paisa.md), [§6](../architecture/06-runtime-view.md) | `bhorsha/src/modules/pricing/pricing.service.ts`, `bhorsha/src/modules/trips/rides.service.ts` | `bhorsha/src/modules/pricing/pricing.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-08 | A rider books a solo or shared ride. The fare is locked at booking and a pickup PIN is issued | `README.md` (section 26) | [ADR-0006](../adr/0006-money-in-integer-paisa.md) | `bhorsha/src/modules/trips/rides.service.ts`, `bhorsha/src/modules/trips/dto/create-ride.dto.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-09 | A driver goes online or offline and posts the current location. Only a verified driver can go online | `README.md` (section 26) | [§5](../architecture/05-building-block-view.md) | `bhorsha/src/modules/fleet/drivers.service.ts`, `bhorsha/src/modules/fleet/drivers.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-10 | A driver adds, lists, updates and soft-deletes vehicles. Seats come from the vehicle type | `README.md` (section 26) | [§5](../architecture/05-building-block-view.md) | `bhorsha/src/modules/fleet/vehicles.service.ts`, `bhorsha/src/modules/fleet/vehicles.controller.ts`, `bhorsha/src/modules/fleet/vehicle-type.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-11 | A driver lists open ride requests within 3 km and accepts one. The first accept wins and the others get 409 | `README.md` (section 26, objectives 1 and 2) | [ADR-0004](../adr/0004-row-locks-for-seat-and-ride-accept.md), [§6](../architecture/06-runtime-view.md) | `bhorsha/src/modules/trips/driver-rides.service.ts`, `bhorsha/src/modules/trips/driver-rides.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` (sequential check only) | Implemented |
| FR-12 | A driver marks arrival, picks up each passenger with the PIN, and drops off. An out-of-order step returns 409 | `README.md` (section 26, objective 3) | [ADR-0004](../adr/0004-row-locks-for-seat-and-ride-accept.md) | `bhorsha/src/modules/trips/driver-rides.service.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-13 | A driver publishes a going-this-way route offer with free seats, and withdraws it | `README.md` (section 26) | [§5](../architecture/05-building-block-view.md) | `bhorsha/src/modules/sharing/route-offers.service.ts`, `bhorsha/src/modules/sharing/route-offers.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-14 | A driver invites a waiting rider who is going the same way. The rider accepts or declines | `README.md` (section 26, objective 1) | [§6](../architecture/06-runtime-view.md) | `bhorsha/src/modules/sharing/ride-invites.service.ts`, `bhorsha/src/modules/sharing/ride-invites.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-15 | A rider asks to join a shared ride or a route offer. The other party accepts, and the seat transaction adds the rider. A seat is never oversold | `README.md` (section 26, objective 1) | [ADR-0004](../adr/0004-row-locks-for-seat-and-ride-accept.md), [§6](../architecture/06-runtime-view.md) | `bhorsha/src/modules/sharing/join-requests.service.ts`, `bhorsha/src/modules/sharing/join-requests.controller.ts` | `bhorsha/test/seat-concurrency-50.e2e-spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-16 | A rider cancels their own seat. A driver cancels the whole ride. A ride with passengers on board cannot be cancelled by the driver | `README.md` (section 26, planned endpoints) | [§6](../architecture/06-runtime-view.md) | `bhorsha/src/modules/trips/rides.service.ts`, `bhorsha/src/modules/trips/rides.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-17 | A rider lists their own rides. Admins and support officers list all rides and read one ride | `README.md` (section 26) | [§5](../architecture/05-building-block-view.md) | `bhorsha/src/modules/trips/rides.service.ts`, `bhorsha/src/modules/trips/rides.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-18 | A rider and a driver rate each other after a trip ends | `README.md` (section 26) | [§5](../architecture/05-building-block-view.md) | `bhorsha/src/modules/trips/ratings.service.ts`, `bhorsha/src/modules/trips/ratings.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-19 | A rider or driver raises an SOS on a ride, or a general SOS. The alert is emailed to the safety inbox. If the email cannot be sent, the caller gets 503 | `README.md` (section 26, "SOS by email") | [§6](../architecture/06-runtime-view.md) | `bhorsha/src/modules/safety/safety.service.ts`, `bhorsha/src/modules/safety/safety.controller.ts`, `bhorsha/src/modules/notify/notify.service.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` (needs a local mail server) | Implemented |
| FR-20 | A user reports a case (overcharge, safety, conduct or other). Support officers assign, review, uphold or dismiss it, and the reporter can withdraw it | `README.md` (section 26) | [§5](../architecture/05-building-block-view.md) | `bhorsha/src/modules/trust/cases.service.ts`, `bhorsha/src/modules/trust/cases.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-21 | Support officers issue, edit, revoke and list strikes. A strike expires after 90 days | `README.md` (section 26) | [§5](../architecture/05-building-block-view.md) | `bhorsha/src/modules/trust/strikes.service.ts`, `bhorsha/src/modules/trust/strikes.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-22 | A struck user appeals a strike once. Another officer decides. The officer who issued the strike cannot decide it | `README.md` (section 26, objective 4) | [§6](../architecture/06-runtime-view.md), [§8](../architecture/08-crosscutting-concepts.md) | `bhorsha/src/modules/trust/appeals.service.ts`, `bhorsha/src/modules/trust/appeals.controller.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-23 | Every create, update and delete is written to the audit log | `README.md` (section 26, objective 5 and bonus items) | [§8](../architecture/08-crosscutting-concepts.md) | `bhorsha/src/modules/audit/audit-logs.service.ts`, `bhorsha/src/modules/trust/cases.service.ts`, `bhorsha/src/modules/trust/strikes.service.ts`, `bhorsha/src/modules/trust/appeals.service.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Partial: only cases, strikes and appeals are logged. Users, vehicles, fare rules and rides are not |
| FR-24 | Support officers and admins read the audit log, filtered by user, entity and date | `README.md` (section 26) | [§8](../architecture/08-crosscutting-concepts.md) | `bhorsha/src/modules/audit/audit-logs.controller.ts`, `bhorsha/src/modules/audit/audit-logs.service.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Implemented |
| FR-25 | A new phone is verified with a one-time code at sign-up | `README.md` (root, section 6 FR-ID-1; section 26 lists it as future work) | [§5](../architecture/05-building-block-view.md) | None in the code | None (no automated test) | Not implemented |

## 3. Non-functional requirements

| ID | Requirement | Source | Design (arc42 / ADR) | Implementation | Verification | Status |
|----|-------------|--------|----------------------|----------------|--------------|--------|
| NFR-01 | Money is stored as whole paisa. Tk appears only at the API edge | `README.md` (root, section 7 NFR-11) | [ADR-0006](../adr/0006-money-in-integer-paisa.md) | `bhorsha/src/common/money.ts`, `bhorsha/src/modules/pricing/pricing.service.ts` | `bhorsha/src/modules/pricing/pricing.service.spec.ts` | Implemented |
| NFR-02 | No oversold seat: 50 parallel requests for the last seat give exactly one winner | `README.md` (root, section 7 NFR-03) | [ADR-0004](../adr/0004-row-locks-for-seat-and-ride-accept.md) | `bhorsha/src/modules/sharing/join-requests.service.ts`, `bhorsha/src/modules/trips/rides.service.ts` | `bhorsha/test/seat-concurrency-50.e2e-spec.ts` | Implemented |
| NFR-03 | No double assignment: exactly one driver wins a ride request under parallel accepts | `README.md` (root, section 7 NFR-03) | [ADR-0004](../adr/0004-row-locks-for-seat-and-ride-accept.md) | `bhorsha/src/modules/trips/driver-rides.service.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` (sequential accept only) | Partial: no parallel test for driver accepts |
| NFR-04 | Passwords are hashed with bcrypt, cost 12 by default, and the hash is never returned | `README.md` (root, section 7 NFR-07) | [§8](../architecture/08-crosscutting-concepts.md) | `bhorsha/src/modules/identity/password.service.ts`, `bhorsha/src/modules/identity/user-response.ts`, `bhorsha/src/modules/identity/entities/user.entity.ts` | `bhorsha/src/modules/identity/auth.service.spec.ts`, `bhorsha/src/modules/identity/users.service.spec.ts` | Implemented |
| NFR-05 | Every request body is checked by a DTO. Unknown fields are refused with 400 | `README.md` (root, section 7 NFR-14) | [§8](../architecture/08-crosscutting-concepts.md), [ADR-0002](../adr/0002-nestjs-modular-monolith.md) | `bhorsha/src/app.setup.ts`, `bhorsha/src/common/filters/validation-exception.factory.ts`, `bhorsha/src/common/input.ts` | `bhorsha/test/all-endpoints.e2e-spec.ts` | Partial: trust and audit bodies are not DTO-checked |
| NFR-06 | Every error has one shape. A 500 never shows a stack trace | `README.md` (root, section 7 NFR-14) | [§8](../architecture/08-crosscutting-concepts.md) | `bhorsha/src/common/filters/all-exceptions.filter.ts`, `bhorsha/src/common/filters/database-error.map.ts` | `bhorsha/src/common/filters/all-exceptions.filter.spec.ts` | Implemented |
| NFR-07 | Access tokens last 15 minutes by default | `README.md` (root, section 7 NFR-07) | [ADR-0005](../adr/0005-jwt-bearer-auth-with-global-guards.md) | `bhorsha/src/modules/identity/identity.module.ts` | `bhorsha/src/common/guards/jwt-auth.guard.spec.ts` (checks the expired-token message, not the lifetime) | Implemented |
| NFR-08 | Rate limits on login, OTP and SOS | `README.md` (root, section 7 NFR-07) | [§11](../architecture/11-risks-and-technical-debt.md) | None in the code | None (no automated test) | Not implemented |
| NFR-09 | A request id follows each request, with traces, metrics and logs | `README.md` (root, section 7 NFR-09; `bhorsha/README.md` bonus items) | [§8](../architecture/08-crosscutting-concepts.md) | `bhorsha/src/common/filters/all-exceptions.filter.ts` (makes an id for each error only) | None (no automated test) | Partial: no request-id middleware and no tracing |
| NFR-10 | Swagger documents every route at /api/docs | `README.md` (section 26, bonus items) | [§8](../architecture/08-crosscutting-concepts.md) | `bhorsha/src/main.ts`, `bhorsha/src/common/decorators/public.decorator.ts` | None (no automated test) | Implemented |
| NFR-11 | Schema changes go through migrations, and the app never changes the schema | `README.md` (section 26, bonus items) | [ADR-0003](../adr/0003-postgresql-typeorm-schema-from-image.md) | `bhorsha/src/app.module.ts` (`synchronize` is off) | None (no automated test) | Partial: `synchronize` is off, but no migration files exist in the repository |
| NFR-12 | The database enforces the key rules: seat counts, ride and passenger state, the fare ceiling, the appeal rule and an append-only audit log | `README.md` (root, section 7 NFR-03 and NFR-04); `bhorsha/doc/databaseSQL.md` | [ADR-0003](../adr/0003-postgresql-typeorm-schema-from-image.md), [ADR-0004](../adr/0004-row-locks-for-seat-and-ride-accept.md) | None in this repository. The rules are in the schema of the database image | None in this repository. The database kit has its own tests (`bhorsha/doc/databaseSQL.md` section 13) | Unverified |
| NFR-13 | Quote p95 under 300 ms and booking p95 under 500 ms | `README.md` (root, section 7 NFR-01) | [§10](../architecture/10-quality-requirements.md) | `bhorsha/src/modules/trips/rides.service.ts`, `bhorsha/src/modules/pricing/pricing.service.ts` | None (no load test for quotes or booking) | Unverified |
| NFR-14 | Required settings are checked at start-up, and the app does not start without them | `README.md` (section 26, bonus items: Env) | [§8](../architecture/08-crosscutting-concepts.md) | `bhorsha/src/config/env.validation.ts`, `bhorsha/src/modules/identity/identity.module.ts` | None (no automated test) | Implemented |

## 4. Coverage summary

| Measure | Count |
|---|---|
| Functional requirements (FR) | 25 |
| Non-functional requirements (NFR) | 14 |
| Total requirements | 39 |
| Requirements with an automated test (FR and NFR) | 31 (24 FR and 7 NFR) |
| Requirements with no automated test | 8 (FR-25, NFR-08, NFR-09, NFR-10, NFR-11, NFR-12, NFR-13, NFR-14) |
| Implemented | 30 |
| Partial | 5 (FR-23, NFR-03, NFR-05, NFR-09, NFR-11) |
| Not implemented | 2 (FR-25, NFR-08) |
| Unverified | 2 (NFR-12, NFR-13) |

The count of automated tests is for the test files in the repository. Those test files need a running database and, for SOS, a local mail server. The counts were not produced by running the tests in this review.

## 5. Gaps

**Requirements without an automated test**

- FR-25 phone verification: not built.
- NFR-08 rate limits: not built.
- NFR-09 request id and tracing: partly built, with no test.
- NFR-10 Swagger: built, but no test checks the document.
- NFR-11 migrations: the repository has none.
- NFR-12 database rules: the schema is outside this repository.
- NFR-13 performance targets: not measured.
- NFR-14 start-up checks: built, with no unit test for `validateEnv`.

**Documented features missing from the code** (from the root README, outside the course scope in section 26, or listed as future work there)

- Phone OTP and password reset (root README sections 6 and 18).
- Driver document upload and admin review of documents (root README FR-DR-1).
- Refresh tokens and device sessions (root README section 18).
- Automatic suspension after three active strikes (root README ADR-018). The code has no strike count.
- Redis for live location and queues, Socket.IO, push notifications.
- Payments, the ledger and idempotency keys (`bhorsha/src/modules/ledger/`, `bhorsha/src/common/idempotency/`). The module is not imported in the app.
- Breakdown handover, evidence PDFs, and waterlogging reports.
- The request-id middleware and logging middleware named in `bhorsha/README.md`.

**Tests that do not test anything yet**

- `bhorsha/test/payments.e2e-spec.ts`, `bhorsha/test/payment-concurrency-50.e2e-spec.ts`, `bhorsha/src/modules/ledger/payments.service.spec.ts` and `bhorsha/src/modules/ledger/ledger.service.spec.ts` contain only placeholder cases. They are not counted above.
- `bhorsha/test/rider-lifecycle.e2e-spec.ts` is out of date. `bhorsha/README.md` says its 14 tests fail. Its rows are not counted as verification for any requirement here.
