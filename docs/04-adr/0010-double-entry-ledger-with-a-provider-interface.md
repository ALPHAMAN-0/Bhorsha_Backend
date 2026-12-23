---
status: accepted
date: 2026-12-07
decision-makers: project maintainers
---

# Double-entry ledger with a provider interface

## Context and Problem Statement

Riders pay in cash or through bKash. The platform takes a commission, and a driver who collects cash owes that commission. There are also refunds, cancellation fees, ride credit and jam protection. An error in money must be found and explained. The platform may not issue its own e-money (root `README.md`, ADR-015), so it can only record who owes whom. Tests and demos must run without a merchant account at bKash. How should the API record money and talk to a payment provider?

## Decision Drivers

* Every paisa can be explained later.
* The same event is never booked twice, even when a request is repeated.
* Tests and demos work without a real payment provider.
* A slow provider never holds a lock in the database.

## Considered Options

* A double-entry ledger in PostgreSQL, with the payment provider behind an interface
* One balance column for each user
* The records of the payment provider as the only source

## Decision Outcome

Chosen option: "A double-entry ledger in PostgreSQL, with the payment provider behind an interface", because each movement has two sides that must match, and a new provider needs only one new class. `LedgerService.post()` is the only code that writes a transfer. The lines of a transfer sum to zero, and both the code and the database check it. A unique business key stops the same event from being booked twice. Saved lines are never changed or deleted, so a correction is a new transfer. A balance is the sum of the lines of an account.

`PaymentProvider` is an interface to create a checkout, complete it, read its state and refund it. `bkash` and `fake` implement it, and `PAYMENT_PROVIDER` picks one. The API first saves what it is about to do, then calls the provider with no transaction open, and then records the result in one transaction.

### Consequences

* Good, because a fare is settled in the same transaction as the drop-off.
* Good, because a nightly check can compare the payments, the ledger and the provider.
* Good, because the end-to-end tests run the whole payment flow with the fake provider.
* Bad, because a balance is computed from all lines of an account, which gets slower as the table grows (inferred).
* Bad, because the ledger only records what the platform owes a driver. The code has no payout ([R25](../02-arc42/11-risks-and-technical-debt.md)).
* Bad, because the fake provider keeps its payments in memory and forgets them after a restart ([R26](../02-arc42/11-risks-and-technical-debt.md)).

### Confirmation

`bhorsha/test/ledger-guards.e2e-spec.ts` checks that the database refuses a transfer that does not sum to zero, and any change of a saved one. `bhorsha/test/payment-concurrency-50.e2e-spec.ts` sends 50 parallel confirms of one payment and expects one transfer. Admins check all sums with `GET /ledger/check`.

## Pros and Cons of the Options

### One balance column for each user

* Good, because a balance is read at once.
* Bad, because the column does not say how the balance came about, and a lost update stays hidden.

### The records of the payment provider as the only source

* Good, because no ledger is needed.
* Bad, because the provider knows nothing about cash fares, commission and dues.

## More Information

Evidence: `bhorsha/src/modules/ledger/ledger.service.ts`, `bhorsha/src/modules/ledger/postings.ts`, `bhorsha/src/modules/ledger/providers/payment-provider.ts`, `bhorsha/src/database/migrations/1796630002000-Ledger.ts`, `bhorsha/src/database/migrations/1796630003000-Payments.ts`. Amounts are whole paisa, as in [ADR-0006](0006-money-in-integer-paisa.md). Points marked (inferred) are reconstructed. See [FR-52 to FR-56 and NFR-16 in the RTM](../05-rtm/README.md).
