# 10. Quality requirements

This section ties the quality goals of §1 to concrete scenarios. Each scenario gives its evidence in the repository. On 2026-12-24 the unit tests named here passed at commit `bca80c4`, and the end-to-end tests at commit `504c0bc`. They check behaviour. No test measures speed or load, so no scenario claims a measured time.

## Quality tree

```mermaid
flowchart LR
    q["Quality of the Bhorsha backend"]
    q --> correct["Functional correctness"]
    q --> reliable["Reliability"]
    q --> safe["Security and accountability"]
    q --> usable["Usability of the API"]

    correct --> money["Money: fare locked, under the ceiling"]
    money --> QS03["QS-03"]
    money --> QS04["QS-04"]
    correct --> books["Ledger: every transfer balances, once"]
    books --> QS12["QS-12"]
    books --> QS13["QS-13"]
    reliable --> seats["Concurrency: one winner for a seat or a ride"]
    seats --> QS01["QS-01"]
    seats --> QS02["QS-02"]
    safe --> auth["Authentication and roles"]
    auth --> QS05["QS-05"]
    auth --> QS06["QS-06"]
    auth --> QS14["QS-14"]
    safe --> audit["Separation of duties and audit"]
    audit --> QS07["QS-07"]
    usable --> errors["Predictable errors and validation"]
    errors --> QS08["QS-08"]
    errors --> QS09["QS-09"]
    usable --> ops["Start-up checks and performance"]
    ops --> QS10["QS-10"]
    ops --> QS11["QS-11"]
```

## Quality scenarios

Each scenario is written as source, stimulus and response. The measure column gives the real measure only when the repository states one.

| ID | Quality | Scenario | Measure | Related requirement | Evidence |
|---|---|---|---|---|---|
| QS-01 | Reliability (concurrency) | 50 riders race for one free seat in a shared ride. The stimulus is 50 parallel accepts | Exactly one seat is created. The other 49 get 409 | [NFR-02](../05-rtm/README.md#non-functional-requirements) | `bhorsha/test/seat-concurrency-50.e2e-spec.ts` (test), `bhorsha/src/modules/sharing/join-requests.service.ts` (code) |
| QS-02 | Reliability (concurrency) | Several drivers accept the same ride request. The stimulus is 50 parallel accepts from 50 drivers who all hold an offer | Exactly one driver gets the ride. The other 49 get 409 | [NFR-03](../05-rtm/README.md#non-functional-requirements) | `bhorsha/test/dispatch-concurrency-50.e2e-spec.ts` (test), `bhorsha/src/modules/trips/driver-rides.service.ts` (code) |
| QS-03 | Functional correctness (money) | An admin sets a base fare above the legal ceiling | 409 with the reason. The rule is unchanged | [FR-06](../05-rtm/README.md#functional-requirements) | `bhorsha/src/modules/pricing/fare-rules.service.spec.ts` (test "refuses a rate above the legal ceiling") |
| QS-04 | Functional correctness (money) | A rider books a shared ride | The shared fare is lower than the solo fare, and the locked fare never exceeds the ceiling | [NFR-01](../05-rtm/README.md#non-functional-requirements) | `bhorsha/src/modules/pricing/pricing.service.spec.ts`, `bhorsha/src/modules/pricing/pricing.service.ts` |
| QS-05 | Security (authentication) | A request has an expired token | 401 "Access token expired" | [FR-03](../05-rtm/README.md#functional-requirements) | `bhorsha/src/common/guards/jwt-auth.guard.spec.ts` (test "says when the token has expired") |
| QS-06 | Security (authorisation) | A rider calls an admin route | 403 with the standard message | [FR-03](../05-rtm/README.md#functional-requirements) | `bhorsha/src/common/guards/roles.guard.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` |
| QS-07 | Security (separation of duties) | A strike issuer tries to decide the appeal | 403 from the service, and the database refuses the same action | [FR-22](../05-rtm/README.md#functional-requirements) | `bhorsha/src/modules/trust/appeals.service.ts`, `bhorsha/doc/databaseSQL.md` (section 8), `bhorsha/test/all-endpoints.e2e-spec.ts` (the issuer gets 403) |
| QS-08 | Usability (errors) | An unexpected server error happens | 500 with a generic message and no stack trace | [NFR-06](../05-rtm/README.md#non-functional-requirements) | `bhorsha/src/common/filters/all-exceptions.filter.spec.ts` |
| QS-09 | Usability (validation) | A body has an unknown field | 400 with the field named | [NFR-05](../05-rtm/README.md#non-functional-requirements) | The global `ValidationPipe` in `bhorsha/src/app.setup.ts`. No unit test. The end-to-end tests use the same pipe |
| QS-10 | Usability (start-up) | The app starts without `DB_NAME` | Start fails with a list of the missing settings | [NFR-14](../05-rtm/README.md#non-functional-requirements) | `bhorsha/src/config/env.validation.ts`. The tests in `bhorsha/src/config/env.validation.spec.ts` check other settings, not this one |
| QS-11 | Performance | Quote p95 under 300 ms | Target from the product README, not measured. No load test for quotes exists | [NFR-13](../05-rtm/README.md#non-functional-requirements) | Target in root `README.md`, section 7. Unverified |
| QS-12 | Functional correctness (money) | A rider presses confirm many times. The stimulus is 50 parallel confirms of one payment | Exactly one transfer is booked | [NFR-16, NFR-17](../05-rtm/README.md#non-functional-requirements) | `bhorsha/test/payment-concurrency-50.e2e-spec.ts` (test), `bhorsha/src/modules/ledger/payments.service.ts` (code) |
| QS-13 | Functional correctness (money) | A bug in the code writes a transfer that does not sum to zero | The database refuses it at commit, and nothing is saved | [NFR-16](../05-rtm/README.md#non-functional-requirements) | `bhorsha/test/ledger-guards.e2e-spec.ts` |
| QS-14 | Security (limits) | Someone tries a sixth password for one phone within 15 minutes | 429 with the time to wait, even if the password is right | [NFR-08](../05-rtm/README.md#non-functional-requirements) | `bhorsha/src/modules/identity/login-limits.service.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` |

## Targets from the product README, not verified here

The root README (section 7) sets performance and scale targets: quote p95 under 300 ms, booking p95 under 500 ms, 5,000 online drivers, and 99.5% uptime. None of them is measured in this repository. They belong to the full product. Treat them as targets, not as results.

**Evidence:** `bhorsha/test/seat-concurrency-50.e2e-spec.ts`, `bhorsha/test/dispatch-concurrency-50.e2e-spec.ts`, `bhorsha/test/payment-concurrency-50.e2e-spec.ts`, `bhorsha/test/ledger-guards.e2e-spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts`, `bhorsha/src/modules/pricing/fare-rules.service.spec.ts`, `bhorsha/src/common/guards/jwt-auth.guard.spec.ts`, `bhorsha/src/common/guards/roles.guard.spec.ts`, `bhorsha/src/common/filters/all-exceptions.filter.spec.ts`, `bhorsha/src/config/env.validation.ts`, root `README.md` (section 7)
