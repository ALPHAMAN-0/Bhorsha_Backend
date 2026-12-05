---
status: accepted
date: 2026-11-12
decision-makers: project maintainers
---

# Row locks and version checks for contested rows

## Context and Problem Statement

Two races can happen. First, several riders can ask for the last free seat on a shared ride at the same moment. Second, several drivers can accept the same ride request at the same moment. The product requirement is that a seat is never oversold and a ride is never given to two drivers (root `README.md`, NFR-03). The course release is checked with a load test of 50 parallel requests for the last seat. How should the API stop these races?

## Decision Drivers

* A seat is never oversold, and a ride is never given to two drivers.
* Losers of a race get a clear answer, and nothing is written for them.
* The approach must work with one API process and one PostgreSQL database, with no extra services.

## Considered Options

* Row locks (`SELECT ... FOR UPDATE`) inside a transaction, plus a `version` column on the ride
* Optimistic concurrency only, with a version check and a retry
* A Redis lock or queue for each ride
* Push offers to drivers in waves, with one job per match

## Decision Outcome

Chosen option: "Row locks inside a transaction, plus a `version` column", because the database lock makes the second request wait and then see the new state, and the work stays in one database with no extra service. Contested rows are locked with `SELECT ... FOR UPDATE` inside a transaction. The ride row also has a `version` column that the updates check. The lock order is fixed: route offer, then ride, then passengers, then join request, then vehicle. The loser of a race gets a 409 and nothing is written. Drivers do not get pushed offers. They list open requests, and the first accept wins.

### Consequences

* Good, because a seat cannot be oversold. A database check also refuses seats below zero, so the rule holds even if the application code is wrong.
* Good, because a loser receives a clear 409 that says the ride is no longer available.
* Good, because the rule is simple to test: 50 requests, one winner.
* Bad, because a locked row blocks other requests until the transaction ends. Long transactions would hurt throughput.
* Bad, because a driver can see a ride that is already gone until the driver refreshes.

### Confirmation

`bhorsha/test/seat-concurrency-50.e2e-spec.ts` sends 50 parallel accepts for one free seat and expects one success and 49 conflicts. The driver accept has only a sequential check, in `bhorsha/test/all-endpoints.e2e-spec.ts`. The lock order is written in `bhorsha/doc/databaseSQL.md`, section 9, and no test checks it.

## Pros and Cons of the Options

### Optimistic concurrency only, with a version check and retry

* Good, because no lock is held while other work runs.
* Bad, because under 50 parallel requests most would retry and then fail. Retry logic adds code (inferred).

### A Redis lock or queue for each ride

* Good, because it works across several API processes.
* Bad, because it adds Redis to the course release, and the lock can expire while the work is still running.
* Rejected for the course release: the root `README.md` section 26 puts Redis out of scope, and one API process does not need it (inferred).

### Push offers to drivers in waves, with one job per match

* Good, because it is closer to the product design, with ranked candidates and fallback waves.
* Bad, because it needs a queue, a worker and push delivery.
* Rejected: out of scope for the course release, which uses a pull model (root `README.md` section 26, "Simplified").

## More Information

Backfilled on 2026-12-05 from the code and converted to MADR on 2026-12-06. Evidence: `bhorsha/src/modules/trips/driver-rides.service.ts`, `bhorsha/src/modules/sharing/join-requests.service.ts`, `bhorsha/src/modules/trips/rides.service.ts`, `bhorsha/test/seat-concurrency-50.e2e-spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts`, `bhorsha/doc/databaseSQL.md`. Row locks with `FOR UPDATE` first appear on 2026-11-12. The original reasoning was not recorded; points marked (inferred) are reconstructed. Known risks: a deadlock returns a database error that is mapped to 409 `BUSY`, and the driver race has no parallel test (see [arc42 §11](../02-arc42/11-risks-and-technical-debt.md)).
