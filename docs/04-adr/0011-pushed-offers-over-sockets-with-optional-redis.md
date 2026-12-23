---
status: accepted
date: 2026-12-08
decision-makers: project maintainers
---

# Pushed offers over sockets, with optional Redis

## Context and Problem Statement

In [ADR-0004](0004-row-locks-for-seat-and-ride-accept.md) drivers list the open requests, and the first accept wins. The nearest driver has no advantage, every driver has to poll, and a rider does not learn that nobody is coming. The product design asks for ranked offers, one by one and then in a wave, and for socket events that are only hints (root `README.md`, ADR-011 and ADR-019). The free hosting plan gives one process and no Redis. How should offers and live updates reach the apps?

## Decision Drivers

* The best-placed driver gets the first chance, and the rider soon hears the result.
* It works on one free process, and later on several.
* A lost message never leaves a wrong state behind.

## Considered Options

* Offers stored in PostgreSQL and sent over Socket.IO, with optional Redis
* Drivers keep listing open requests (the pull model)
* One queue job for each search, with BullMQ and Redis

## Decision Outcome

Chosen option: "Offers stored in PostgreSQL and sent over Socket.IO, with optional Redis", because the database already holds the ride and its lock, and no new service is needed to start. Each offer is a row in `dispatch_attempts`. A search offers the ride to one driver at a time for 12 seconds. After three offers it goes to three drivers at once. A timed job in the API process takes the next step every second and locks each ride first.

Socket events are hints that go out after the commit. Commands stay on REST, and a client reads the state over REST when it missed an event. With `REDIS_URL`, live positions, socket tickets and events are shared between API processes. Without it they stay in memory, and one process may run. `DISPATCH_ENABLED=false` brings the pull model back.

This record changes one point of ADR-0004: drivers get offers. The row locks and version checks of that record still decide who wins, so it stays accepted.

### Consequences

* Good, because a driver holds at most one open offer, and only a driver with an offer can accept.
* Good, because a search survives a restart, as its state is in the database.
* Good, because every offer is kept, so staff can see why a ride found no driver.
* Bad, because the job runs inside the API process. When the free service sleeps, no offer moves on ([R24](../02-arc42/11-risks-and-technical-debt.md)).
* Bad, because there are no push notifications. A driver needs an open app to get an offer in time.
* Bad, because drivers are ranked by straight-line pickup time, not by road time.

### Confirmation

`bhorsha/test/dispatch.e2e-spec.ts` checks the order, the wave, the retry and the withdrawn offers. `bhorsha/test/dispatch-concurrency-50.e2e-spec.ts` sends 50 parallel accepts from 50 offered drivers and expects one winner. `bhorsha/src/modules/realtime/realtime.gateways.spec.ts` checks who may open which namespace.

## Pros and Cons of the Options

### Drivers keep listing open requests (the pull model)

* Good, because it is simple and needs no socket.
* Bad, because the fastest finger wins, not the best-placed driver.

### One queue job for each search, with BullMQ and Redis

* Good, because it is the product design, and the jobs can run in a separate process.
* Bad, because it needs Redis and a worker from the first day (inferred).

## More Information

Evidence: `bhorsha/src/modules/dispatch/dispatch.service.ts`, `bhorsha/src/modules/dispatch/dispatch-plan.ts`, `bhorsha/src/modules/realtime/realtime.module.ts`, `bhorsha/src/modules/realtime/realtime-io.adapter.ts`, `bhorsha/src/database/migrations/1796630010000-Dispatch.ts`. Dispatch and the sockets were added on 2026-12-08. Points marked (inferred) are reconstructed. See [FR-38 to FR-41 in the RTM](../05-rtm/README.md#functional-requirements) and the flow in [arc42 §6.5](../02-arc42/06-runtime-view.md#65-dispatch-from-a-booking-to-a-driver).
