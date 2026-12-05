---
status: accepted
date: 2026-11-12
decision-makers: project maintainers
---

# Money as integer paisa, fare locked at booking

## Context and Problem Statement

Fares are small amounts of money multiplied by distances. Floating-point numbers can make totals drift by a paisa. Riders are promised a fixed fare, and the legal fare ceiling must hold for each booking. The product design says a fare is locked at booking and never exceeds the ceiling (root `README.md` section 13 and FR-PR-2). How should amounts be stored and calculated?

## Decision Drivers

* Totals add up exactly, with no rounding drift.
* The fare the rider saw at booking is the fare that is charged.
* The legal ceiling holds for each booking, and a dispute can be checked later.

## Considered Options

* Whole paisa as `bigint` in the database, Tk at the API edge
* Exact decimal numbers in the database
* Floating-point Tk in the database and in the code
* Recalculate the fare when the driver accepts

## Decision Outcome

Chosen option: "Whole paisa as `bigint` in the database, Tk at the API edge", because integer arithmetic adds up exactly, and a stored snapshot keeps the fare that was locked. The database stores every amount as a whole number of paisa. The API takes and returns Tk with up to two decimals. Conversion happens at the edge, in `bhorsha/src/common/money.ts`. A booking stores the locked fare, the ceiling and a snapshot of the inputs. The locked fare is `min(solo or shared fare, ceiling)`.

### Consequences

* Good, because totals add up exactly. A shared fare is rounded once, in `bhorsha/src/modules/pricing/pricing.service.ts`.
* Good, because the stored snapshot lets a support officer see how a fare was made.
* Good, because the ceiling check runs at quote time and at booking, from the same rule.
* Bad, because every amount needs a conversion when it crosses the API. Forgetting one would return paisa where Tk is expected.
* Bad, because rounding rules are part of the contract. Changing them changes past fares only if they are recomputed, which the snapshot avoids.

### Confirmation

`bhorsha/src/modules/pricing/pricing.service.spec.ts` tests the fare calculation. `bhorsha/src/modules/pricing/fare-rules.service.spec.ts` tests the ceiling refusal. The `*_paisa` columns and `bhorsha/src/common/money.ts` are the only conversion points (review).

## Pros and Cons of the Options

### Exact decimal numbers in the database

* Good, because SQL does exact decimal arithmetic, and no conversion is needed in SQL.
* Bad, because JavaScript has no native decimal type, so conversions still happen in the code (inferred).
* Not discussed in the repository. The paisa approach was chosen (inferred).

### Floating-point Tk in the database and in the code

* Good, because it is simple to read.
* Bad, because of rounding errors, and totals that do not add up.
* Rejected. The database notes say "No floats of Taka" (`bhorsha/doc/databaseSQL.md`, section 2).

### Recalculate the fare when the driver accepts

* Good, because it always uses the current fare rule.
* Bad, because a rider can be charged more than the price shown at booking, which breaks the product promise.
* Rejected: the product promise is a fare locked at booking (root `README.md` section 2). Recalculation does not exist in the code.

## More Information

Backfilled on 2026-12-05 from the code and converted to MADR on 2026-12-06. Evidence: `bhorsha/src/common/money.ts`, `bhorsha/src/modules/pricing/pricing.service.ts`, `bhorsha/src/modules/pricing/entities/fare-rule.entity.ts`, `bhorsha/src/modules/trips/entities/ride-passenger.entity.ts`, `bhorsha/doc/databaseSQL.md`. The paisa columns first appear on 2026-11-12. The original reasoning was not recorded; points marked (inferred) are reconstructed. Known risks: an admin can change the base fare and the rate, and those changes are not versioned, so a quote and a later booking can differ. The distance can come from the client (see [arc42 §11](../02-arc42/11-risks-and-technical-debt.md), R3).
