# 1. Introduction and goals

## Purpose

Bhorsha (ভরসা, "trust") is a ride-hailing and ride-sharing platform for Dhaka. The product idea is in the root [README.md](../../README.md) (sections 2 and 3). This repository holds only the backend API of the CSC4161 course release. The course release is backend-only and is shown through Swagger UI and Postman (root README section 26; `bhorsha/README.md`).

The API covers four roles: rider, driver, admin and support officer.

## Key features in the code

Each feature below exists in `bhorsha/src/modules/`. Section 5 maps them to modules.

- **Accounts and login.** Riders and drivers register themselves. Login uses phone and password and returns a JWT access token. Admins create staff accounts.
- **Fleet.** Drivers manage their vehicles, go online or offline, and post their location. Only a verified driver can go online.
- **Fare rules.** Admins read and change the fare rule for each vehicle type. A change above the legal ceiling is refused with 409.
- **Fare quotes and booking.** A rider gets a fare quote before booking. Booking locks the fare in the database.
- **Driver requests and rides.** A driver lists open ride requests within 3 km and accepts one. Then the driver arrives, picks up the rider with a 4-digit PIN, and drops off.
- **Going-this-way offers and invites.** A driver publishes a route with free seats. A driver can invite a waiting rider. A rider can ask to join a shared ride or a route offer.
- **Seat transaction.** When a join request is accepted, the seat is taken inside one transaction. The last seat can be taken only once.
- **Ratings, SOS and support.** Riders and drivers rate each other after a trip. SOS sends an email to a safety inbox. Support officers handle cases, strikes and appeals.

## Quality goals

| Priority | Goal | Why |
|---|---|---|
| 1 | Money is correct: a fare is locked at booking and never exceeds the legal ceiling | The product promise is "fare-locked" (root README section 2). |
| 2 | Contested rows are never double-assigned: one driver per ride, no oversold seat | Concurrency rules are a stated requirement (root README NFR-03). |
| 3 | Predictable API: every request body is validated and every error has one shape | Clients and Swagger depend on it (root README NFR-14, ADR-026). |
| 4 | Accountability: roles are checked, and support decisions are separated and logged | Trust and fair enforcement are product goals. |
| 5 | The whole system runs locally and on free hosting | The course release must cost nothing (`bhorsha/README.md`, root README section 19). |

## Stakeholders

| Stakeholder | Interest |
|---|---|
| Course team (the four module owners named in the root README, section 1) | Build and demonstrate the API, and write the report |
| Course instructor and markers (inferred from root README section 26) | Check the five minimum requirements and bonus items |
| Riders and drivers in Dhaka (root README section 2) | Fair fares, safe trips, reliable bookings |
| Admins and support officers | Verify drivers, set fares, handle cases and appeals |
| Safety operations inbox | Receives SOS emails (`bhorsha/src/modules/safety/safety.service.ts`) |

Where the README names a person, this document uses the role instead.
