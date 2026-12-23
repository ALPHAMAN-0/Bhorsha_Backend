# 6. Runtime view

This section shows six scenarios from the code. Each diagram follows the real call order in the source files. The participant names are the ones used in [C4 Level 2](../03-c4-model/02-container.md) and [Level 3](../03-c4-model/03-component.md).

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
    JG->>DB: load the user and the session named in the token
    DB-->>JG: id, role, isActive, suspendedUntil, state of the session
    alt user missing or inactive
        JG-->>C: 401 Account not found or deactivated
    else session ended
        JG-->>C: 401 Logged out, with the reason
    else user and session are live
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

Source: `bhorsha/src/common/guards/jwt-auth.guard.ts`, `bhorsha/src/common/guards/auth-user.ts`, `bhorsha/src/common/guards/roles.guard.ts`, `bhorsha/src/modules/identity/jwt.strategy.ts`, `bhorsha/src/modules/identity/sessions.service.ts` (`authenticate`), `bhorsha/src/common/interceptors/transform.interceptor.ts`. A suspended user passes the guards. The actions that a suspension blocks check it themselves ([§8](08-crosscutting-concepts.md)).

## 6.2 Driver accepts a ride request

Up to three drivers can hold an offer for the same ride at the same time ([6.5](#65-dispatch-from-a-booking-to-a-driver)). Only the first accept gets the ride.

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
    S->>DB: check that Driver A holds an open offer for ride 7
    S->>DB: SELECT vehicle of Driver A FOR SHARE
    S->>DB: UPDATE ride 7 to ACCEPTED where status is REQUESTED and version matches
    S->>DB: mark the offer ACCEPTED, withdraw the other open offers
    S->>DB: COMMIT
    S-->>D1: 200 accepted
    S-->>D2: live event, the offer is withdrawn
    S->>DB: BEGIN, SELECT ride 7 FOR UPDATE, waits
    DB-->>S: row now ACCEPTED
    S->>DB: ROLLBACK
    S-->>D2: 409 Ride is no longer available
```

Source: `bhorsha/src/modules/trips/driver-rides.service.ts` (`accept`, `lockRide`, `markAccepted`), `bhorsha/src/modules/dispatch/dispatch.service.ts` (`claimOffer`, `markAccepted`). The driver must be online and not suspended, and both rules are checked before the transaction starts. The row is locked before the status check, so the second driver waits and then sees the new status. With `DISPATCH_ENABLED=false` no offer is needed: drivers list the open requests of the last 10 minutes within 3 km and accept one of them.

The test `bhorsha/test/dispatch-concurrency-50.e2e-spec.ts` sends 50 parallel accepts from 50 drivers who all hold an offer. It expects exactly one success.

## 6.3 Seat transaction: a driver accepts a join request, or a rider accepts an invite

A join request becomes a seat only when the other party accepts. The transaction writes the request, the ride and the seat together, and rolls back if the seat is gone.

```mermaid
sequenceDiagram
    participant A as Accepting user (client)
    participant J as Sharing (JoinRequestsService)
    participant R as Trips (RidesService)
    participant DB as PostgreSQL database

    A->>J: POST accept for join request 3
    J->>J: check flood reports and zone rules on the rider's route
    J->>DB: BEGIN
    J->>DB: SELECT join request 3, with expiry check
    J->>J: check the user is the answering party
    J->>DB: lock both user rows FOR SHARE, refuse a suspended user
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

Source: `bhorsha/src/modules/sharing/join-requests.service.ts` (`respondJoinRequest`, `rideForOffer`), `bhorsha/src/modules/trips/rides.service.ts` (`lockRides`, `insertSeat`, `takeSeats`, `releaseWaitingBooking`). The row-lock order follows `bhorsha/doc/databaseSQL.md`, section 9. A join request that has expired is refused with a 409 (`This request has expired`), and the expiry is set by `RIDER_REQUEST_TTL_SECONDS`, 12 seconds by default (see [FR-26](../05-rtm/README.md#functional-requirements)). When a request is made or answered, both sides get the live event `join:updated`. `GET /join-requests/my` then gives them the first name and the rating of the other side.

The load test `bhorsha/test/seat-concurrency-50.e2e-spec.ts` sends 50 parallel accepts for one free seat. The test expects one success and 49 responses with 409.

## 6.4 SOS alert

```mermaid
sequenceDiagram
    participant U as Rider or driver (client)
    participant SO as Safety (SafetyController)
    participant SS as Safety (SafetyService)
    participant DB as PostgreSQL database
    participant RT as Realtime (RealtimeService)
    participant N as Notify (NotifyService and SmsProvider)

    U->>SO: POST SOS for a ride, or POST SOS for a general alert
    SO->>SO: check that the caller is on the ride, and the limit
    SO->>SS: trigger the SOS with user, ride and location
    SS->>DB: INSERT the alert with the driver and the vehicle of this moment
    SS->>RT: send sos:alert to the open ops consoles
    par email
        SS->>N: email to the fixed safety inbox
        N-->>SS: sent or failed
    and SMS
        SS->>N: SMS with the tracking link to the emergency contact
        N-->>SS: sent, failed or no contact saved
    end
    SS->>DB: UPDATE the alert with both results
    alt the email or the SMS was sent
        SS-->>U: 201 alert with the tracking link and the 999 shortcut
    else neither was sent
        SS-->>U: 503 SERVICE_UNAVAILABLE, call 999
    end
```

Source: `bhorsha/src/modules/safety/safety.controller.ts`, `bhorsha/src/modules/safety/safety.service.ts`, `bhorsha/src/modules/notify/notify.service.ts`, `bhorsha/src/modules/notify/sms.provider.ts`. For a ride SOS the caller must be on the ride (`bhorsha/test/all-endpoints.e2e-spec.ts` checks the 403 case). After 5 alerts in 10 minutes the next one gets a 429. The send is not retried. The only SMS provider writes the text to the log. In production nobody gets it, so there it counts as failed ([R21](11-risks-and-technical-debt.md)).

**Reading the alerts.** Support officers and admins list them with `GET /sos`, newest first. Each item has the person with the phone number to call, the ride, the position, and whether the email and the SMS went out. The driver and the plate are those of the moment of the SOS, even if the driver cancelled the ride later. While the ride is under way the position is the driver's live one. Otherwise it is the place where the SOS was sent.

**The tracking link.** Whoever has the link opens `GET /track/:token` without a login, for 2 hours. A browser gets a small page that updates by itself (`bhorsha/src/modules/safety/tracking-page.ts`), and an app that asks for JSON gets JSON. It says whether the person is in the vehicle, waits for it or has left the ride. While they are on the ride it shows the live position of the driver. It always shows the place of the SOS. After a driver cancels, it still names the driver and the plate of the moment of the SOS. The database stores only a hash of the token, and no log keeps the token.

## 6.5 Dispatch: from a booking to a driver

```mermaid
sequenceDiagram
    participant C as Rider (client)
    participant T as Trips (RidesService)
    participant DP as Dispatch (DispatchService)
    participant DB as PostgreSQL database
    participant RT as Realtime (RealtimeService)
    participant D as Driver (client)

    C->>T: POST a booking
    T->>T: check flood reports and zone rules, compute the fare
    T->>DB: BEGIN, INSERT ride and seat, start the search, COMMIT
    T->>DP: take the first step
    loop until a driver accepts or nobody is left
        DP->>DB: lock the ride, close the offers older than 12 seconds
        DP->>DP: rank the free drivers near the pickup
        DP->>DB: INSERT one offer, or three at once after three that failed
        DP->>RT: after the commit, send the offer
        RT-->>D: live event with fare, distance, time and destination area
    end
    alt a driver accepts, see 6.2
        D->>T: POST accept
        RT-->>C: live event, the ride is ACCEPTED
    else nobody accepts
        DP->>DB: set dispatch_status to NO_DRIVERS
        RT-->>C: live event, the rider can ask again
    end
```

Source: `bhorsha/src/modules/trips/rides.service.ts` (`createRide`), `bhorsha/src/modules/dispatch/dispatch.service.ts` (`startRun`, `advanceLocked`), `bhorsha/src/modules/dispatch/dispatch-plan.ts`, `bhorsha/src/modules/dispatch/candidates.ts`. The booking answers after the first step. A timed job takes the later steps every second and locks each ride with `SKIP LOCKED`, so two processes never work on the same ride. A driver holds at most one open offer. The ride stays `REQUESTED` during the search. The settings are in `bhorsha/src/modules/dispatch/dispatch-settings.ts`.

## 6.6 Payment through bKash, and the drop-off

```mermaid
sequenceDiagram
    participant C as Rider (client)
    participant T as Trips (RidesController)
    participant P as Ledger (PaymentsService)
    participant DB as PostgreSQL database
    participant B as Payment provider
    participant DR as Trips (DriverRidesService)

    C->>T: POST payment for the ride, with an Idempotency-Key
    T->>P: start a payment for the rider's seat
    P->>DB: INSERT the payment as PENDING
    P->>B: create a checkout, no transaction is open
    B-->>P: reference and address of the checkout page
    P-->>C: address of the checkout page
    C->>B: pay
    C->>P: POST confirm
    P->>B: ask for the result
    B-->>P: paid, with the amount
    P->>DB: BEGIN, payment SUCCEEDED, transfer into FARES_HELD, COMMIT
    Note over DR,DB: later, at the drop-off
    DR->>DB: BEGIN, close the seat, complete the ride after the last seat
    DR->>DB: transfer from FARES_HELD to the driver and the platform
    DR->>DB: COMMIT
```

Source: `bhorsha/src/modules/ledger/payments.service.ts` (`start`, `confirm`), `bhorsha/src/modules/ledger/ledger.service.ts` (`recordPayment`, `settleFare`), `bhorsha/src/modules/trips/driver-rides.service.ts` (`dropoff`). For a cash fare there is no payment: at the drop-off the driver owes the commission as dues. The word of the client is never enough. Only the answer of the provider makes a payment `SUCCEEDED`. A timed job asks the provider again about payments that stay open (`bhorsha/src/modules/ledger/payment-sweep.service.ts`). The checkout page sends the payer back to the web app, or to the driver app when a driver pays dues there (`returnTo`). After the drop-off, `GET /rides/:id` shows how the seat was paid: in cash, through bKash, with ride credit.

## Other flows

- **Quote before booking.** The quote route calls `PricingService.calculateQuote`. Nothing is written (`bhorsha/src/modules/trips/rides.service.ts`, `getQuote`).
- **Driver registration.** Checks the one-time code, then creates the user row and the driver profile row in one transaction (`bhorsha/src/modules/identity/auth.service.ts`, `insertAccount`).
- **Refresh.** A refresh token works once and is swapped for a new pair of tokens. If a used token comes back, the session ends. For 30 seconds a repeat is taken as a lost answer (`bhorsha/src/modules/identity/sessions.service.ts`).
- **Breakdown handover.** The driver reports a breakdown, and the ride waits as `AWAITING_HANDOVER`. Nearby drivers see it, and the first accept takes over all passengers. After 10 minutes without a driver the ride ends, and each passenger pays for the part they rode (`bhorsha/src/modules/trips/handover.service.ts`).
- **Strike and suspension.** A third active strike suspends the user for 7 days, in the transaction that adds the strike. A driver is set offline at once (`bhorsha/src/modules/trust/suspensions.service.ts`).
- **Appeal decision.** Locks the strike row, rejects the decision if the officer who decides issued the strike, and writes the audit entry (`bhorsha/src/modules/trust/appeals.service.ts`). A database trigger enforces the same rule (`bhorsha/doc/databaseSQL.md`, section 8).

**Evidence:** `bhorsha/src/common/guards/jwt-auth.guard.ts`, `bhorsha/src/modules/trips/driver-rides.service.ts`, `bhorsha/src/modules/sharing/join-requests.service.ts`, `bhorsha/src/modules/safety/safety.service.ts`, `bhorsha/src/modules/dispatch/dispatch.service.ts`, `bhorsha/src/modules/ledger/payments.service.ts`, `bhorsha/src/modules/trust/appeals.service.ts`, `bhorsha/test/seat-concurrency-50.e2e-spec.ts`
