# C4 Level 4: Code, core domain model

This class diagram shows the core entities of the API and how they relate. It is for developers. Only the fields that matter for the relations are shown. Personal data fields and the stored PIN are left out. The entities map to tables that the database image and the migrations create (`synchronize` is off).

```mermaid
classDiagram
    class User {
        +int id
        +string fullName
        +string phone
        +Role role
        +bool isActive
        +timestamptz suspendedUntil
    }
    class DriverProfile {
        +int userId
        +string licenceNo
        +DriverVerification verification
        +DriverAvailability status
    }
    class Vehicle {
        +int id
        +VehicleType type
        +int seats
        +deletedAt
    }
    class FareRule {
        +int id
        +VehicleType vehicleType
        +bigint basePaisa
        +bigint perKmPaisa
        +bigint perMinPaisa
        +int shareDiscountBps
        +timestamptz effectiveFrom
    }
    class Ride {
        +int id
        +VehicleType vehicle_type
        +bool is_shared
        +smallint seats_free
        +RideStatus status
        +int version
    }
    class RidePassenger {
        +int id
        +smallint seats
        +PassengerStatus status
        +bigint locked_fare_paisa
        +bigint ceiling_paisa
    }
    class JoinRequest {
        +int id
        +JoinRequestStatus status
        +smallint seats
        +bigint quoted_fare_paisa
        +timestamptz expires_at
    }
    class Rating {
        +int id
        +smallint stars
        +string comment
    }
    class SupportCase {
        +int id
        +CaseType type
        +CaseStatus status
        +text description
    }
    class Strike {
        +int id
        +StrikeStatus status
        +timestamptz expires_at
    }
    class Appeal {
        +int id
        +AppealStatus status
        +text statement
    }
    class PaymentIntent {
        +int id
        +PaymentPurpose purpose
        +PaymentStatus status
        +bigint amountPaisa
        +string provider
    }
    class LedgerAccount {
        +int id
        +AccountKind kind
        +int ownerUserId
    }
    class LedgerTransfer {
        +bigint id
        +TransferKind kind
        +string businessKey
    }
    class LedgerEntry {
        +bigint id
        +bigint amountPaisa
    }

    User "1" -- "0..1" DriverProfile : has profile
    DriverProfile "1" --> "0..*" Vehicle : owns
    Ride "1" --> "1..*" RidePassenger : carries
    JoinRequest "0..*" --> "0..1" Ride : joins
    User "1" --> "0..*" RidePassenger : rides as
    Ride "1" --> "0..*" Rating : rated in
    SupportCase "1" --> "0..*" Strike : leads to
    Strike "1" --> "0..1" Appeal : appealed by
    RidePassenger "0..1" --> "0..*" PaymentIntent : paid through
    RidePassenger "0..1" --> "0..*" LedgerTransfer : booked in
    PaymentIntent "0..1" --> "0..*" LedgerTransfer : booked in
    LedgerTransfer "1" --> "2..*" LedgerEntry : has lines
    LedgerAccount "1" --> "0..*" LedgerEntry : adds up
```

## Notes

- Money is `bigint` paisa in the database (`basePaisa`, `locked_fare_paisa`, and so on). The API converts to Tk at the edge (see [ADR-0006](../04-adr/0006-money-in-integer-paisa.md)).
- `Ride.version` is the optimistic check used by the driver actions (see [ADR-0004](../04-adr/0004-row-locks-for-seat-and-ride-accept.md)).
- `RidePassenger` holds one rider's seat, with their own pickup and drop-off points and the locked fare. Its pickup PIN is not shown here.
- The entries of a `LedgerTransfer` sum to zero, and a balance is the sum of the entries of a `LedgerAccount` (see [ADR-0010](../04-adr/0010-double-entry-ledger-with-a-provider-interface.md)). A cash fare has no `PaymentIntent`, and a payment of dues has no `RidePassenger`.
- `FareRule` has a new row for each change, with the time from which it holds.
- Tables that the code reads only with raw SQL have no entity class, so they are not drawn. Examples are `route_offers`, `dispatch_attempts`, `ride_legs`, `auth_sessions`, `flood_reports` and `sos_events`.
- `DriverProfile` and `User` have nullable and personal fields that are not drawn.

**Evidence:** `bhorsha/src/modules/identity/entities/user.entity.ts`, `bhorsha/src/modules/fleet/entities/driver-profile.entity.ts`, `bhorsha/src/modules/fleet/entities/vehicle.entity.ts`, `bhorsha/src/modules/pricing/entities/fare-rule.entity.ts`, `bhorsha/src/modules/trips/entities/ride.entity.ts`, `bhorsha/src/modules/trips/entities/ride-passenger.entity.ts`, `bhorsha/src/modules/trips/entities/rating.entity.ts`, `bhorsha/src/modules/sharing/entities/join-request.entity.ts`, `bhorsha/src/modules/trust/entities/support-case.entity.ts`, `bhorsha/src/modules/trust/entities/strike.entity.ts`, `bhorsha/src/modules/trust/entities/appeal.entity.ts`, `bhorsha/src/modules/ledger/entities/ledger-account.entity.ts`, `bhorsha/src/modules/ledger/entities/ledger-entry.entity.ts`, `bhorsha/src/modules/ledger/entities/payment-intent.entity.ts`
