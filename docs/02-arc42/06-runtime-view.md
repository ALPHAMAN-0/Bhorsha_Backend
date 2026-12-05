# 6. Runtime view

This section shows four scenarios from the code. Each diagram follows the real call order in the source files. The participant names are the ones used in [C4 Level 2](../03-c4-model/02-container.md) and [Level 3](../03-c4-model/03-component.md).

## 6.1 Authenticated request

Every route except those marked `@Public()` needs a Bearer token. The two global guards run first, in this order.

```mermaid
sequenceDiagram
    participant C as Client applications
    participant JG as Common (JwtAuthGuard)
    participant DB as PostgreSQL database
    participant RG as Common (RolesGuard)
    participant H as Identity, Trips or other module

    C->>JG: request with Authorization Bearer token
    JG->>JG: verify signature and expiry (HS256)
    JG->>DB: load user by id from token
    DB-->>JG: id, role, isActive, suspendedUntil
    alt user missing or inactive
        JG-->>C: 401 Account not found or deactivated
    else user found
        JG->>RG: request.user set
        RG->>RG: compare role with @Roles list
        alt role not allowed
            RG-->>C: 403 You do not have permission to do this
        else allowed
            RG->>H: call handler
            H-->>C: data, wrapped in the success envelope
        end
    end
```

Source: `bhorsha/src/common/guards/jwt-auth.guard.ts`, `bhorsha/src/common/guards/auth-user.ts`, `bhorsha/src/common/guards/roles.guard.ts`, `bhorsha/src/modules/identity/jwt.strategy.ts`, `bhorsha/src/common/interceptors/transform.interceptor.ts`.

## 6.2 Driver accepts a ride request

Two drivers can accept the same request. Only the first one gets it.

```mermaid
sequenceDiagram
    participant D1 as Driver A (client)
    participant D2 as Driver B (client)
    participant S as Trips (DriverRidesService)
    participant DB as PostgreSQL database

    D1->>S: POST accept for ride 7
    D2->>S: POST accept for ride 7
    S->>DB: BEGIN, SELECT ride 7 FOR UPDATE
    DB-->>S: row locked for Driver A
    S->>DB: SELECT vehicle of Driver A FOR SHARE
    S->>DB: UPDATE ride 7 to ACCEPTED where status is REQUESTED and version matches
    S->>DB: COMMIT
    S-->>D1: 200 accepted
    S->>DB: BEGIN, SELECT ride 7 FOR UPDATE, waits
    DB-->>S: row now ACCEPTED
    S->>DB: ROLLBACK
    S-->>D2: 409 Ride is no longer available
```

Source: `bhorsha/src/modules/trips/driver-rides.service.ts` (`accept`, `lockRide`, `markAccepted`). The driver must be online first, and that rule is checked before the transaction starts. The rule for the request radius is in the same service (3 km). The row is locked before the status check, so the second driver waits and then sees the new status.

## 6.3 Seat transaction: a driver accepts a join request, or a rider accepts an invite

A join request becomes a seat only when the other party accepts. The transaction writes three tables and rolls back if the seat is gone.

```mermaid
sequenceDiagram
    participant A as Accepting user (client)
    participant J as Sharing (JoinRequestsService)
    participant R as Trips (RidesService)
    participant DB as PostgreSQL database

    A->>J: POST accept for join request 3
    J->>DB: BEGIN
    J->>DB: SELECT join request 3, with expiry check
    J->>J: check the user is the answering party
    J->>DB: lock route offer if one is linked
    J->>R: find the live seat for the rider
    J->>DB: lock target ride and any waiting ride, in id order
    J->>J: check the ride is shared, running, and has enough free seats
    alt seat no longer available
        J->>DB: ROLLBACK
        J-->>A: 409 Seat no longer available
    else seat available
        J->>R: release the rider's waiting booking, if any
        J->>R: insert the ride_passengers row with the locked fare
        J->>R: subtract the seats from the rides row
        J->>DB: mark the join request ACCEPTED
        J->>DB: COMMIT
        J-->>A: 201 with the new seat
    end
```

Source: `bhorsha/src/modules/sharing/join-requests.service.ts` (`respondJoinRequest`, `rideForOffer`), `bhorsha/src/modules/trips/rides.service.ts` (`lockRides`, `insertSeat`, `takeSeats`, `releaseWaitingBooking`). The row-lock order follows `bhorsha/doc/databaseSQL.md`, section 9. A join request that has expired is refused with a 409 (`This request has expired`), and the expiry is set by `RIDER_REQUEST_TTL_SECONDS`, 12 seconds by default (see [FR-26](../05-rtm/README.md#functional-requirements)).

The load test `bhorsha/test/seat-concurrency-50.e2e-spec.ts` sends 50 parallel accepts for one free seat. The test expects one success and 49 responses with 409.

## 6.4 SOS alert

```mermaid
sequenceDiagram
    participant U as Rider or driver (client)
    participant SO as Safety (SafetyController)
    participant SS as Safety (SafetyService)
    participant N as Notify (NotifyService)
    participant M as SMTP mail server

    U->>SO: POST SOS for a ride, or POST SOS for a general alert
    SO->>SS: trigger the SOS with user, ride and location
    SS->>N: send email to the fixed safety inbox
    N->>M: connect, HELO, MAIL FROM, RCPT TO, DATA
    alt SMTP accepted the message
        M-->>N: 250
        N-->>SS: sent
        SS-->>U: 201 alert with sent_to
    else no answer in 3 seconds or SMTP error
        N-->>SS: not sent
        SS-->>U: 503 SERVICE_UNAVAILABLE
    end
```

Source: `bhorsha/src/modules/safety/safety.controller.ts`, `bhorsha/src/modules/safety/safety.service.ts`, `bhorsha/src/modules/notify/notify.service.ts`. For a ride SOS the caller must be on the ride (`bhorsha/test/all-endpoints.e2e-spec.ts` checks the 403 case). The send is not retried.

## Other flows

- **Quote before booking.** The quote route calls `PricingService.calculateQuote`. Nothing is written (`bhorsha/src/modules/trips/rides.service.ts`, `getQuote`).
- **Driver registration.** Creates the user row and the driver profile row in one transaction (`bhorsha/src/modules/identity/auth.service.ts`, `insertAccount`).
- **Appeal decision.** Locks the strike row, rejects the decision if the officer who decides issued the strike, and writes the audit entry (`bhorsha/src/modules/trust/appeals.service.ts`). A database trigger enforces the same rule (`bhorsha/doc/databaseSQL.md`, section 8).

**Evidence:** `bhorsha/src/common/guards/jwt-auth.guard.ts`, `bhorsha/src/modules/trips/driver-rides.service.ts`, `bhorsha/src/modules/sharing/join-requests.service.ts`, `bhorsha/src/modules/safety/safety.service.ts`, `bhorsha/src/modules/trust/appeals.service.ts`, `bhorsha/test/seat-concurrency-50.e2e-spec.ts`
