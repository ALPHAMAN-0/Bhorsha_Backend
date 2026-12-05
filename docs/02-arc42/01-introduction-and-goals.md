# 1. Introduction and goals

This section says what the backend does, which features the code holds, which quality goals come first, and who cares about the system.

## Purpose

Bhorsha ("trust" in Bengali) is a ride-hailing and ride-sharing platform for Dhaka. The product idea is in the root [README.md](../../README.md), sections 2 and 3. This repository holds only the backend API of the CSC4161 course release. The course release is backend-only and is shown through Swagger UI and Postman (root `README.md`, section 26, and `bhorsha/README.md`).

The API covers four roles: rider, driver, admin and support officer.

## Key features in the code

Each feature below exists in `bhorsha/src/modules/`. [Section 5](05-building-block-view.md) maps them to modules. The full list with IDs is in the [RTM](../05-rtm/README.md#functional-requirements).

- **Accounts and login.** Riders and drivers register themselves. Login uses phone and password and returns a JWT access token. Admins create staff accounts. (FR-01, FR-02, FR-04)
- **Fleet.** Drivers manage their vehicles, go online or offline, and post their location. Only a verified driver can go online. (FR-05, FR-09, FR-10)
- **Fare rules.** Admins read and change the fare rule for each vehicle type. A change above the legal ceiling is refused with 409. (FR-06)
- **Fare quotes and booking.** A rider gets a fare quote before booking. Booking locks the fare in the database and issues a pickup PIN. (FR-07, FR-08, FR-27)
- **Driver requests and rides.** A driver lists open ride requests within 3 km and accepts one. The driver then marks arrival, picks up the rider with the 4-digit PIN, and drops off. (FR-11, FR-12)
- **Going-this-way offers and invites.** A driver publishes a route with free seats. A driver can invite a waiting rider. A rider can ask to join a shared ride or a route offer. (FR-13, FR-14, FR-15)
- **Seat transaction.** When a join request is accepted, the seat is taken inside one transaction. The last seat can be taken only once. (FR-15, NFR-02)
- **Ratings, SOS and support.** Riders and drivers rate each other after a trip. SOS sends an email to a safety inbox. Support officers handle cases, strikes and appeals. (FR-18, FR-19, FR-20, FR-21, FR-22)

## Quality goals

| Priority | Quality goal (ISO 25010) | Motivation | Requirements |
|---|---|---|---|
| 1 | Functional correctness: a fare is locked at booking and never exceeds the legal ceiling | The product promise is "fare-locked" (root `README.md`, section 2) | [FR-06, FR-08](../05-rtm/README.md#functional-requirements), [NFR-01](../05-rtm/README.md#non-functional-requirements) |
| 2 | Reliability: contested rows are never double-assigned, one driver per ride and no oversold seat | Concurrency rules are a stated requirement (root `README.md`, NFR-03). The course release is checked with 50 parallel requests | [NFR-02, NFR-03](../05-rtm/README.md#non-functional-requirements) |
| 3 | Security: roles are checked on every route, and support decisions are separated and logged | Trust and fair enforcement are product goals (inferred from the product design). Accountability is partial: only some writes are logged | [FR-03, FR-22, FR-23](../05-rtm/README.md#functional-requirements), [NFR-04, NFR-07](../05-rtm/README.md#non-functional-requirements) |
| 4 | Usability: the API is predictable, with every body validated and every error in one shape | Clients and Swagger depend on it (root `README.md`, NFR-14 and ADR-026) | [NFR-05, NFR-06, NFR-10, NFR-15](../05-rtm/README.md#non-functional-requirements) |

The course release must also run locally and on a free hosting plan (`bhorsha/README.md`, root `README.md` section 19). That constraint is in [section 2](02-architecture-constraints.md). It has no requirement ID in the RTM.

## Stakeholders

| Role | Expectation |
|---|---|
| Course team (the four module owners named in the root README, section 1) | Build and demonstrate the API, and write the report |
| Course instructor and markers (inferred from root `README.md`, section 26) | Check the minimum requirements and the bonus items |
| Riders and drivers in Dhaka (root `README.md`, section 2) | Fair fares, safe trips, reliable bookings |
| Admins | Verify drivers, set fares and create staff accounts |
| Support officers | Handle cases, strikes and appeals |
| Safety operations inbox | Receives SOS emails (`bhorsha/src/modules/safety/safety.service.ts`) |

Where the root README names a person, this document uses the role instead.

**Evidence:** `bhorsha/src/modules/`, `bhorsha/README.md`, root `README.md` (sections 2, 3, 19, 26), `bhorsha/src/modules/safety/safety.service.ts`
