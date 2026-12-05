---
status: accepted
date: 2026-11-13
decision-makers: project maintainers
---

# One response envelope and one error shape

## Context and Problem Statement

The API has several kinds of client: a web front end, a mobile app and Swagger. Each one must read every success and every error in the same way, without special cases per route. The product design asks for predictable responses with one error shape (root `README.md`, NFR-14 and ADR-026). How should success responses and error responses be shaped?

## Decision Drivers

* Every client parses the same success shape and the same error shape.
* Error responses never show a stack trace.
* The shape is applied in one place, not in each controller.

## Considered Options

* One success envelope and one error filter for every route
* Raw resource bodies, with the HTTP status as the only signal
* The default error body of each controller, with no global shape

## Decision Outcome

Chosen option: "One success envelope and one error filter for every route", because one interceptor and one filter give every client the same shape, and no controller has to repeat it. `TransformInterceptor` wraps every success in `success`, `message`, `data` and `meta`. `AllExceptionsFilter` turns every error into `success: false` with an `error` object holding `code`, `message` and `details`, and a `meta` object. The filter is registered as `APP_FILTER` in `bhorsha/src/app.module.ts`, and the interceptor is registered in `bhorsha/src/app.setup.ts`.

### Consequences

* Good, because clients read one shape for success and one for errors.
* Good, because the filter logs each server error with its stack, and the response body has no stack trace.
* Good, because the 400 validation errors use the same error object with a list of fields.
* Bad, because every client must read `data` inside the envelope.
* Bad, because the request id is created for each error, not taken from the request. No middleware sets it.
* Bad, because the untyped trust and audit bodies sit outside the DTO validation, so their errors are hand-written (see [arc42 §8](../02-arc42/08-crosscutting-concepts.md)).

### Confirmation

`bhorsha/src/common/filters/all-exceptions.filter.spec.ts` checks the error shape and the 500 body. The end-to-end tests in `bhorsha/test/all-endpoints.e2e-spec.ts` read `data` from each response through one helper. The helper does not check each field of the envelope.

## Pros and Cons of the Options

### Raw resource bodies, with the HTTP status as the only signal

* Good, because each response is only the data.
* Bad, because a client cannot read the error message or the field list in one place.
* Bad, because the list pages would need their own place for paging information (inferred).

### The default error body of each controller

* Good, because it needs no global code.
* Bad, because each controller can return a different shape, and validation errors do not follow one format (inferred).
* Not chosen: NFR-14 in the root README asks for one error shape.

## More Information

Backfilled on 2026-12-05 from the code and converted to MADR on 2026-12-06. Evidence: `bhorsha/src/common/interceptors/transform.interceptor.ts`, `bhorsha/src/common/filters/all-exceptions.filter.ts`, `bhorsha/src/common/filters/validation-exception.factory.ts`, `bhorsha/src/app.setup.ts`, `bhorsha/src/app.module.ts`. The response envelope was added on 2026-11-13, and the global exception filter on 2026-11-19. The original reasoning was not recorded; points marked (inferred) are reconstructed. Related: [ADR-0002](0002-nestjs-modular-monolith.md) (the filters and interceptors apply to every route) and [NFR-06 and NFR-15 in the RTM](../05-rtm/README.md#non-functional-requirements).
