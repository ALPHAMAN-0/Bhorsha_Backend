import { paisaToTk } from '../../common/money.js';

/** What a driver earned from their rides in a period, in paisa, read from the ride rows. */
export interface RideEarnings {
  cancellationFeesPaisa: number;
  cancellationFeeCount: number;
  cashFaresPaisa: number;
  cashRideCount: number;
  /** The commission the driver owes on those cash fares. */
  cashCommissionPaisa: number;
  /** What the platform paid the driver as jam protection (ledger postings jam:*) in the period. */
  jamProtectionPaisa: number;
}

/**
 * Read from the ride rows, not from ledger entries: cash a driver holds is not posted (README §14,
 * the ledger records obligations). A seat's cash part is its fare less what its bKash payment
 * paid; the commission is the rate locked in the seat's pricing snapshot ($4 when it has none).
 * A seat can have several payment intents (paid, refunded, paid again): they are added up per seat
 * first, so a seat is one row and its fare is counted once.
 *
 * jamProtectionPaisa is the exception: jam protection is money the platform pays, so it is a ledger
 * posting (business key jam:<passengerId>); it is summed from the driver's DRIVER_EARNINGS entries
 * of those transfers, by the date they were posted.
 */
export const RIDE_EARNINGS_SQL = `
WITH cash AS (
  SELECT p.locked_fare_paisa - LEAST(p.locked_fare_paisa, GREATEST(0, coalesce(i.net_paisa, 0))) AS cash_paisa,
         coalesce((p.pricing_snapshot->>'commissionBps')::int, $4::int) AS bps
    FROM ride_passengers p
    JOIN rides r ON r.id = p.ride_id
    LEFT JOIN LATERAL (
           SELECT sum(pi.amount_paisa - pi.refunded_paisa) AS net_paisa
             FROM payment_intents pi
            WHERE pi.ride_passenger_id = p.id AND pi.purpose = 'RIDE_FARE' AND pi.status IN ('SUCCEEDED', 'REFUNDED')
         ) i ON true
   WHERE r.driver_id = $1 AND p.status = 'DROPPED'
     AND p.dropped_at >= coalesce($2::timestamptz, '-infinity') AND p.dropped_at < coalesce($3::timestamptz, 'infinity')
)
SELECT (SELECT coalesce(sum(cancel_fee_paisa), 0)::bigint
          FROM ride_passengers
         WHERE cancel_fee_driver_id = $1 AND cancel_fee_paisa > 0
           AND cancelled_at >= coalesce($2::timestamptz, '-infinity') AND cancelled_at < coalesce($3::timestamptz, 'infinity')) AS "cancellationFeesPaisa",
       (SELECT count(*)::int
          FROM ride_passengers
         WHERE cancel_fee_driver_id = $1 AND cancel_fee_paisa > 0
           AND cancelled_at >= coalesce($2::timestamptz, '-infinity') AND cancelled_at < coalesce($3::timestamptz, 'infinity')) AS "cancellationFeeCount",
       coalesce(sum(cash_paisa), 0)::bigint AS "cashFaresPaisa",
       count(*) FILTER (WHERE cash_paisa > 0)::int AS "cashRideCount",
       coalesce(sum(round(cash_paisa * bps / 10000.0)), 0)::bigint AS "cashCommissionPaisa",
       (SELECT coalesce(-sum(e.amount_paisa), 0)::bigint
          FROM ledger_transfers t
          JOIN ledger_entries e ON e.transfer_id = t.id
          JOIN ledger_accounts a ON a.id = e.account_id AND a.kind = 'DRIVER_EARNINGS' AND a.owner_user_id = $1
         WHERE t.business_key LIKE 'jam:%'
           AND t.created_at >= coalesce($2::timestamptz, '-infinity') AND t.created_at < coalesce($3::timestamptz, 'infinity')) AS "jamProtectionPaisa"
  FROM cash`;

/** The totals for the API, in Tk, with the period they cover. */
export function toRideEarningsView(totals: RideEarnings, period: { from: string | null; to: string | null }) {
  return {
    /** The period the totals cover (from inclusive, to exclusive); null: unbounded. */
    periodFrom: period.from,
    periodTo: period.to,
    /** Cancellation fees riders paid you for seats cancelled in the period (also in earningsTk). */
    cancellationFeesEarnedTk: paisaToTk(totals.cancellationFeesPaisa),
    cancellationFeeCount: totals.cancellationFeeCount,
    /** Cash part of the fares of rides you dropped off in the period, before commission. */
    cashFaresCollectedTk: paisaToTk(totals.cashFaresPaisa),
    cashRideCount: totals.cashRideCount,
    /** Commission you owe the platform on those cash fares. */
    cashCommissionTk: paisaToTk(totals.cashCommissionPaisa),
    /** Jam protection the platform paid you in the period (also in earningsTk). */
    jamProtectionTk: paisaToTk(totals.jamProtectionPaisa),
    /** cashFaresCollectedTk - cashCommissionTk: what you keep of the cash fares. */
    netCashEarningsTk: paisaToTk(totals.cashFaresPaisa - totals.cashCommissionPaisa),
  };
}
