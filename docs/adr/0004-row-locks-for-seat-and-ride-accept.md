# ADR-0004: Row locks and version checks for contested rows

**Date**: unknown
**Status**: accepted
**Deciders**: repository maintainers
**Backfilled**: yes, reconstructed from the code on 2026-12-05. The original decision date is unknown; the earliest evidence is the current source tree.

## Context

Two situations can race. First, several riders can ask for the last free seat on a shared ride at the same moment. Second, several drivers can accept the same ride request at the same moment. The product requirement is that a seat is never oversold and a ride is never given to two drivers (root `README.md`, NFR-03). The course release is judged on a load test with 50 parallel requests for the last seat.

## Decision

Contested rows are locked inside a transaction with `SELECT ... FOR UPDATE`. The ride row also has a `version` column that updates check. The lock order is fixed: route offer, then ride, then passengers, then join request, then vehicle. The loser of a race gets 409 and nothing is written. Drivers do not get pushed offers. They list open requests, and the first accept wins.

## Alternatives Considered

### Alternative 1: Optimistic concurrency only, with a version check and retry

- **Pros**: No locks are held while other work runs.
- **Cons**: Under 50 parallel requests, most would retry and fail. Retry logic is more code.
- **Why not**: The product design uses locks for these rows (root `README.md` section 26, "Transaction scenarios"). Not discussed in more detail in the repository. (inferred)

### Alternative 2: A Redis lock or queue for each ride

- **Pros**: Works across several API processes.
- **Cons**: Adds Redis to the course release. The lock can expire while the work is still running.
- **Why not**: Redis is out of scope for the course release (root `README.md` section 26). The database lock is enough while there is one API process. (inferred)

### Alternative 3: Push offers to drivers in waves, with one job per match

- **Pros**: Closer to the product design. Ranked candidates and fallback waves.
- **Cons**: Needs a queue, a worker and push delivery.
- **Why not**: Out of scope for the course release. The code uses a pull model instead, as the scope section says (root `README.md` section 26, "Simplified").

## Consequences

### Positive

- A seat cannot be oversold, even with the application code wrong, because a database check also refuses seats below zero.
- Losers receive a clear 409 with a message that says the ride is gone.
- The rule is simple to test: 50 requests, one winner.

### Negative

- A locked row blocks other requests until the transaction ends. Long transactions would hurt throughput.
- Drivers can see a ride that is already gone until they refresh.

### Risks

- A bug that takes locks in a different order can cause deadlocks. Postgres then returns an error that the filter maps to 409 `BUSY`. The fixed order is documented in `bhorsha/doc/databaseSQL.md` section 9, but it is not checked by a test.
- The accept race has only a sequential test in `bhorsha/test/all-endpoints.e2e-spec.ts`. The 50-request test covers the seat race, not the driver race.
