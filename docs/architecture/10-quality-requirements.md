# 10. Quality requirements

## Quality tree

```mermaid
flowchart TD
    q["Quality of Bhorsha backend"]
    q --> correct["Correctness"]
    q --> safe["Security and access"]
    q --> usable["Usability of the API"]
    q --> ops["Operability"]

    correct --> money["Money: fare locked, under ceiling"]
    correct --> seats["Concurrency: one winner for a seat or ride"]
    safe --> auth["Authentication and roles"]
    safe --> audit["Accountability: audit and separation of duties"]
    usable --> errors["Predictable errors and validation"]
    usable --> docs["Swagger documentation"]
    ops --> local["Runs locally in Docker"]
    ops --> free["Runs on free hosting"]
```

## Quality scenarios

The table gives the stimulus, the expected response and the evidence in the repository. "Documented" means the README reports the result. This document did not run the tests.

| ID | Quality | Scenario | Expected response | Evidence |
|---|---|---|---|---|
| QS-01 | Concurrency | 50 riders race for one free seat in a shared ride | Exactly one seat is created. The other 49 get 409 | `bhorsha/test/seat-concurrency-50.e2e-spec.ts` (test), `bhorsha/src/modules/sharing/join-requests.service.ts` (code). Documented as passing in `bhorsha/README.md` |
| QS-02 | Concurrency | Two drivers accept the same ride request | The first gets success. The second gets 409 | Sequential check in `bhorsha/test/all-endpoints.e2e-spec.ts`. The code path is `bhorsha/src/modules/trips/driver-rides.service.ts`. No parallel test for drivers exists |
| QS-03 | Money | An admin sets a base fare above the legal ceiling | 409 with the reason. The rule is unchanged | `bhorsha/src/modules/pricing/fare-rules.service.spec.ts` (test "refuses a rate above the legal ceiling") |
| QS-04 | Money | A rider books a shared ride | The shared fare is lower than the solo fare, and the locked fare never exceeds the ceiling | `bhorsha/src/modules/pricing/pricing.service.spec.ts`, `bhorsha/src/modules/pricing/pricing.service.ts` |
| QS-05 | Security | A request has an expired token | 401 "Access token expired" | `bhorsha/src/common/guards/jwt-auth.guard.spec.ts` (test "says when the token has expired") |
| QS-06 | Security | A rider calls an admin route | 403 with the standard message | `bhorsha/src/common/guards/roles.guard.spec.ts`, `bhorsha/test/all-endpoints.e2e-spec.ts` |
| QS-07 | Security | A strike issuer tries to decide the appeal | 403, and the database refuses the same action | `bhorsha/src/modules/trust/appeals.service.ts`, `bhorsha/doc/databaseSQL.md` section 8 |
| QS-08 | Errors | An unexpected server error happens | 500 with a generic message and no stack trace | `bhorsha/src/common/filters/all-exceptions.filter.spec.ts` |
| QS-09 | Errors | A body has an unknown field | 400 with the field named | Global `ValidationPipe` in `bhorsha/src/app.setup.ts`. No unit test. Covered by e2e tests that use the same pipe |
| QS-10 | Operability | Start without `DB_NAME` | Start fails with a list of the missing settings | `bhorsha/src/config/env.validation.ts` |
| QS-11 | Performance | Quote p95 under 300 ms (product target) | Not measured | No load test for quotes in the repository. Unverified |

## Targets from the product README, not verified here

The root README (section 7) sets performance and scale targets: quote p95 under 300 ms, booking p95 under 500 ms, 5,000 online drivers, and 99.5% uptime. None of them are measured in this repository. They belong to the full product. Treat them as targets, not as results.
