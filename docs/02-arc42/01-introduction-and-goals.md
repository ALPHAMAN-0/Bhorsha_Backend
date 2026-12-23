# 1. Introduction and goals

This section says what the backend does, which features the code holds, which quality goals come first, and who cares about the system.

## Purpose

Bhorsha ("trust" in Bengali) is a ride-hailing and ride-sharing platform for Dhaka. The product idea is in the root [README.md](../../README.md), sections 2 and 3. This repository holds the backend API in `bhorsha/` and the driver app in `driver-app/`. The web app for riders and staff is in a separate repository (`Bhorsha_Frontend`). The CSC4161 course release is backend-only and is shown through Swagger UI and Postman (root `README.md`, section 26, and `bhorsha/README.md`). The API also has product features that are outside that release, such as payments and dispatch ([section 3](03-context-and-scope.md#scope)).

The API covers four roles: rider, driver, admin and support officer.

## Key features in the code

Each feature below exists in `bhorsha/src/modules/`, except the driver app. [Section 5](05-building-block-view.md) maps them to modules. The full list with IDs is in the [RTM](../05-rtm/README.md#functional-requirements).

- **Accounts and login.** Riders and drivers register themselves with a one-time code. Login uses phone and password and returns a short access token and a refresh token. A driver can be logged in on one device only. Admins create staff accounts. (FR-01, FR-02, FR-04, FR-25, FR-29, FR-30)
- **Fleet.** Drivers manage their vehicles, upload their papers, go online or offline, and post their location. Only a verified driver can go online. A driver whose location stops arriving is set offline. (FR-05, FR-09, FR-10, FR-31, FR-32, FR-33)
- **Fare rules.** Admins read and change the fare rule for each vehicle type. Each change is a new version. A change above the legal ceiling is refused with 409. (FR-06, FR-35)
- **Fare quotes and booking.** A rider gets a fare quote before booking. Booking locks the fare in the database and issues a pickup PIN. A late cancel can cost a fee. (FR-07, FR-08, FR-27, FR-34, FR-42)
- **Dispatch and rides.** A booked ride is offered to nearby drivers one by one, and then to three at once. The first accept wins. The driver then marks arrival, picks up the rider with the 4-digit PIN, and drops off. After a breakdown another driver can take the ride over. (FR-11, FR-12, FR-38, FR-50)
- **Live updates.** Ride status, offers and the driver's position go to the apps over Socket.IO. A rider and the driver can chat, with phone numbers hidden. (FR-41, FR-43)
- **Going-this-way offers and invites.** A driver publishes a route with free seats. A driver can invite a waiting rider. A rider can ask to join a shared ride or a route offer. A shared booking first tries to join a ride that goes the same way. (FR-13, FR-14, FR-15, FR-46, FR-47)
- **Seat transaction.** When a join request is accepted, the seat is taken inside one transaction. The last seat can be taken only once. (FR-15, NFR-02)
- **Payments and ledger.** A rider pays in cash or through bKash. Every money movement is a transfer in a double-entry ledger. The platform takes a commission, and a driver who collects cash owes it as dues. (FR-52 to FR-56, NFR-16)
- **Floods and zone rules.** Users report deep water, and staff ban vehicle types in an area. A booking checks both on the route. (FR-57, FR-58, FR-59)
- **Ratings, SOS and support.** Riders and drivers rate each other after a trip. SOS alerts a safety inbox and the ops console, and prepares an SMS with a tracking link for the emergency contact. Support officers handle cases with evidence, strikes and appeals. Three active strikes suspend a user. (FR-18 to FR-22, FR-44, FR-60, FR-61)
- **Driver app.** A driver signs up, sends papers, answers offers, runs rides, shares seats and pays dues in a web page of their own. It calls the same API as every other client. (FR-64)

## Quality goals

| Priority | Quality goal (ISO 25010) | Motivation | Requirements |
|---|---|---|---|
| 1 | Functional correctness: a fare is locked at booking and never exceeds the legal ceiling | The product promise is "fare-locked" (root `README.md`, section 2) | [FR-06, FR-08](../05-rtm/README.md#functional-requirements), [NFR-01](../05-rtm/README.md#non-functional-requirements) |
| 2 | Reliability: contested rows are never double-assigned, one driver per ride and no oversold seat | Concurrency rules are a stated requirement (root `README.md`, NFR-03). The course release is checked with 50 parallel requests | [NFR-02, NFR-03](../05-rtm/README.md#non-functional-requirements) |
| 3 | Security: roles are checked on every route, and support decisions are separated and logged | Trust and fair enforcement are product goals (inferred from the product design). Accountability is partial: six write routes leave no audit row | [FR-03, FR-22, FR-23](../05-rtm/README.md#functional-requirements), [NFR-04, NFR-07](../05-rtm/README.md#non-functional-requirements) |
| 4 | Usability: the API is predictable, with every body validated and every error in one shape | Clients and Swagger depend on it (root `README.md`, NFR-14 and ADR-026) | [NFR-05, NFR-06, NFR-10, NFR-15](../05-rtm/README.md#non-functional-requirements) |

The course release must also run locally and on a free hosting plan (`bhorsha/README.md`, root `README.md` section 19). That constraint is in [section 2](02-architecture-constraints.md). It has no requirement ID in the RTM.

## Stakeholders

| Role | Expectation |
|---|---|
| Course team (the four module owners named in the root README, section 1) | Build and demonstrate the API, and write the report |
| Course instructor and markers (inferred from root `README.md`, section 26) | Check the minimum requirements and the bonus items |
| Riders and drivers in Dhaka (root `README.md`, section 2) | Fair fares, safe trips, reliable bookings |
| Admins | Verify drivers and their papers, set fares and zone rules, and create staff accounts |
| Support officers | Handle cases, strikes, appeals and SOS alerts |
| Safety operations inbox | Receives SOS emails (`bhorsha/src/modules/safety/safety.service.ts`) |
| Emergency contacts of users | Get an SMS with a tracking link after an SOS. No SMS gateway is connected yet ([R21](11-risks-and-technical-debt.md)) |

Where the root README names a person, this document uses the role instead.

**Evidence:** `bhorsha/src/modules/`, `bhorsha/README.md`, `driver-app/README.md`, root `README.md` (sections 2, 3, 19, 26), `bhorsha/src/modules/safety/safety.service.ts`
