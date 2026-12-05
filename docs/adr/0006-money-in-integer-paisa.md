# ADR-0006: Money as integer paisa, fare locked at booking

**Date**: unknown
**Status**: accepted
**Deciders**: repository maintainers
**Backfilled**: yes, reconstructed from the code on 2026-12-05. The original decision date is unknown; the earliest evidence is the current source tree.

## Context

Fares are small amounts of money that are multiplied by distances. Floating-point numbers can make totals drift by a paisa. Riders are promised a fixed fare, and the legal fare ceiling must hold for each booking. The product design says a fare is locked at booking and never exceeds the ceiling (root `README.md` section 13 and FR-PR-2).

## Decision

The database stores every amount as a whole number of paisa (`bigint`). The API takes and returns Tk with up to two decimals. Conversion happens at the edge, in `bhorsha/src/common/money.ts`. A booking stores the locked fare, the ceiling and a snapshot of the inputs. The locked fare is `min(solo or shared fare, ceiling)`.

## Alternatives Considered

### Alternative 1: Decimal numbers in the database

- **Pros**: Exact decimal arithmetic in SQL. No conversion needed in the API.
- **Cons**: Needs care in JavaScript, where decimals are not native. Conversions still occur.
- **Why not**: Not discussed in the repository. The paisa approach was chosen. (inferred)

### Alternative 2: Floating-point Tk in the database and code

- **Pros**: Simple to read.
- **Cons**: Rounding errors, and totals that do not add up.
- **Why not**: The database notes say "No floats of Taka" (`bhorsha/doc/databaseSQL.md` section 2).

### Alternative 3: Recalculate the fare when the driver accepts

- **Pros**: Always uses the current fare rule.
- **Cons**: A rider can be charged more than the price shown at booking. The product promise breaks.
- **Why not**: The product promise is a fare locked at booking (root `README.md` section 2). Recalculation is not in the code.

## Consequences

### Positive

- Totals add up exactly. Shared fares are rounded once, in `bhorsha/src/modules/pricing/pricing.service.ts`.
- The stored snapshot lets a support officer see how a fare was made.
- The ceiling check runs at quote time and at booking, from the same rule.

### Negative

- Every amount needs a conversion when it crosses the API. Forgetting one would return paisa where Tk is expected.
- Rounding rules are part of the contract. Changing them changes past fares only if they are recomputed, which the snapshot avoids.

### Risks

- The fare rule can be changed by an admin. The ceiling columns are protected by a database trigger, but the base fare and rate are not versioned (see the scope in root `README.md` section 26). A quote made before a change and a booking made after it can differ.
- Distance comes partly from the client when `distance_km` is sent. See [11](../architecture/11-risks-and-technical-debt.md), R3.
