import {
  type AccountRef,
  AccountKind,
  platform,
  userAccount,
} from './accounts.js';

/**
 * One recipe per money event. Each recipe returns the lines of one transfer, and the lines of a
 * transfer always sum to zero (the database checks it again at commit). "A -> B" means debit A,
 * credit B: A gets +amount, B gets -amount.
 *
 *   Cash ride, at drop-off          DRIVER_DUES -> PLATFORM_COMMISSION (commission)
 *   Ride credit used for a fare     RIDER_CREDIT -> DRIVER_DUES (the driver collected that much less cash)
 *   Unpaid fees with a cash fare    DRIVER_DUES -> RIDER_DUES (the driver collected the fees in cash)
 *   bKash payment confirmed         GATEWAY_CLEARING -> FARES_HELD (fare)
 *   bKash ride, at drop-off         FARES_HELD -> DRIVER_EARNINGS (fare - commission)
 *                                   FARES_HELD -> PLATFORM_COMMISSION (commission)
 *   Refund owed (cancel, case)      FARES_HELD -> REFUNDS_PAYABLE, then
 *   Refund paid by bKash            REFUNDS_PAYABLE -> GATEWAY_CLEARING
 *   Driver pays dues by bKash       GATEWAY_CLEARING -> DRIVER_DUES
 *   Change the driver couldn't give DRIVER_DUES -> RIDER_CREDIT
 *   Cancellation fee                RIDER_DUES -> DRIVER_EARNINGS (cash), or FARES_HELD -> DRIVER_EARNINGS (paid)
 *   Jam protection                  JAM_PROTECTION -> DRIVER_EARNINGS
 *
 * Commission is whole paisa: commission = round(fare * bps / 10000), and the driver gets
 * fare - commission, so the two parts always add up to the fare. The rate is locked in the
 * passenger's pricing_snapshot at booking, like the fare.
 */

export interface Line {
  account: AccountRef;
  amountPaisa: number;
}

/** debit -> credit, for one amount. Nothing for a zero amount. */
export function move(
  debit: AccountRef,
  credit: AccountRef,
  amountPaisa: number,
): Line[] {
  if (amountPaisa === 0) {
    return [];
  }
  return [
    { account: debit, amountPaisa },
    { account: credit, amountPaisa: -amountPaisa },
  ];
}

/** Commission in whole paisa: round(fare * bps / 10000). */
export function commissionOf(farePaisa: number, commissionBps: number): number {
  return Math.round((farePaisa * commissionBps) / 10_000);
}

/** A share of an amount in whole paisa, split by weights; the parts always add up to the amount. */
export function splitByWeights(
  amountPaisa: number,
  weights: number[],
): number[] {
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (total <= 0) {
    return weights.map((_, i) => (i === weights.length - 1 ? amountPaisa : 0));
  }
  const parts = weights.map((w) => Math.floor((amountPaisa * w) / total));
  // The paisa lost to rounding go to the last share, so nothing goes missing.
  parts[parts.length - 1] += amountPaisa - parts.reduce((sum, p) => sum + p, 0);
  return parts;
}

/** Cash fare at drop-off: the driver collected the fare and owes the platform its commission. */
export function cashFare(driverId: number, commissionPaisa: number): Line[] {
  return move(
    userAccount(AccountKind.DRIVER_DUES, driverId),
    platform(AccountKind.PLATFORM_COMMISSION),
    commissionPaisa,
  );
}

/**
 * Cash fare on a ride whose driver changed (breakdown handover, FR-HO-3): the last driver
 * collected the whole fare in cash. They owe the commission and the earlier drivers' shares;
 * the platform owes each earlier driver their share.
 */
export function cashFareAcrossLegs(
  collectingDriverId: number,
  commissionPaisa: number,
  earlierShares: { driverId: number; amountPaisa: number }[],
): Line[] {
  const lines = cashFare(collectingDriverId, commissionPaisa);
  for (const share of earlierShares) {
    lines.push(
      ...move(
        userAccount(AccountKind.DRIVER_DUES, collectingDriverId),
        userAccount(AccountKind.DRIVER_EARNINGS, share.driverId),
        share.amountPaisa,
      ),
    );
  }
  return lines;
}

/** A fare paid by bKash, at drop-off: from FARES_HELD to each driver and to the commission. */
export function digitalFare(
  commissionPaisa: number,
  driverShares: { driverId: number; amountPaisa: number }[],
): Line[] {
  const lines = move(
    platform(AccountKind.FARES_HELD),
    platform(AccountKind.PLATFORM_COMMISSION),
    commissionPaisa,
  );
  for (const share of driverShares) {
    lines.push(
      ...move(
        platform(AccountKind.FARES_HELD),
        userAccount(AccountKind.DRIVER_EARNINGS, share.driverId),
        share.amountPaisa,
      ),
    );
  }
  return lines;
}

/** Ride credit used to pay part of a cash fare: the driver collected that much less cash. */
export function creditUsed(
  riderId: number,
  driverId: number,
  amountPaisa: number,
): Line[] {
  return move(
    userAccount(AccountKind.RIDER_CREDIT, riderId),
    userAccount(AccountKind.DRIVER_DUES, driverId),
    amountPaisa,
  );
}

/** Unpaid cancellation fees collected in cash with a fare: the driver now owes them to the platform. */
export function feesCollected(
  riderId: number,
  driverId: number,
  amountPaisa: number,
): Line[] {
  return move(
    userAccount(AccountKind.DRIVER_DUES, driverId),
    userAccount(AccountKind.RIDER_DUES, riderId),
    amountPaisa,
  );
}

/** Change the driver couldn't give, kept as the rider's ride credit; the driver owes it. */
export function changeToCredit(
  driverId: number,
  riderId: number,
  amountPaisa: number,
): Line[] {
  return move(
    userAccount(AccountKind.DRIVER_DUES, driverId),
    userAccount(AccountKind.RIDER_CREDIT, riderId),
    amountPaisa,
  );
}

/** A bKash payment confirmed by the provider: the money is on its way to the platform. */
export function paymentReceived(
  target: AccountRef,
  amountPaisa: number,
): Line[] {
  return move(platform(AccountKind.GATEWAY_CLEARING), target, amountPaisa);
}

/** A driver paid their dues through bKash: they owe that much less. */
export function duesPaid(driverId: number, amountPaisa: number): Line[] {
  return paymentReceived(userAccount(AccountKind.DRIVER_DUES, driverId), amountPaisa);
}

/**
 * A refund the platform now owes, taken from where the money sits (each debit), into
 * REFUNDS_PAYABLE until the provider pays it out.
 */
export function refundOwed(debits: Line[]): Line[] {
  const total = debits.reduce((sum, line) => sum + line.amountPaisa, 0);
  const lines = debits.filter((line) => line.amountPaisa !== 0);
  if (total !== 0) {
    lines.push({ account: platform(AccountKind.REFUNDS_PAYABLE), amountPaisa: -total });
  }
  return lines;
}

/**
 * Where a refund comes from once the fare was shared out at drop-off: back from the platform's
 * commission and each driver's earnings, in the same proportions as the fare was split.
 * shares: what each got of the fare (the commission and the driver lines of the DIGITAL_FARE).
 */
export function refundFromShares(
  amountPaisa: number,
  shares: { account: AccountRef; amountPaisa: number }[],
): Line[] {
  const parts = splitByWeights(
    amountPaisa,
    shares.map((share) => share.amountPaisa),
  );
  return shares.map((share, i) => ({ account: share.account, amountPaisa: parts[i] }));
}

/** A refund the platform owes, out of a held fare. */
export function refundDue(amountPaisa: number): Line[] {
  return move(
    platform(AccountKind.FARES_HELD),
    platform(AccountKind.REFUNDS_PAYABLE),
    amountPaisa,
  );
}

/** The refund went out through bKash. */
export function refundPaid(amountPaisa: number): Line[] {
  return move(
    platform(AccountKind.REFUNDS_PAYABLE),
    platform(AccountKind.GATEWAY_CLEARING),
    amountPaisa,
  );
}

/** A cancellation fee for the driver: from a paid fare, or owed by the rider when they pay cash. */
export function cancellationFee(
  riderId: number,
  driverId: number,
  amountPaisa: number,
  fromPaidFare: boolean,
): Line[] {
  return move(
    fromPaidFare
      ? platform(AccountKind.FARES_HELD)
      : userAccount(AccountKind.RIDER_DUES, riderId),
    userAccount(AccountKind.DRIVER_EARNINGS, driverId),
    amountPaisa,
  );
}

/** Jam protection: the platform pays the driver for a trip far slower than predicted. */
export function jamProtection(driverId: number, amountPaisa: number): Line[] {
  return move(
    platform(AccountKind.JAM_PROTECTION),
    userAccount(AccountKind.DRIVER_EARNINGS, driverId),
    amountPaisa,
  );
}

/** The opposite lines: undoes a transfer without touching it (entries are append-only). */
export function reversal(lines: Line[]): Line[] {
  return lines.map((line) => ({
    account: line.account,
    amountPaisa: -line.amountPaisa,
  }));
}

/** Throws unless the lines can make a transfer: 2+ whole, non-zero amounts summing to zero. */
export function assertBalanced(lines: Line[]): void {
  if (lines.length < 2) {
    throw new Error(`A transfer needs at least two lines, got ${lines.length}`);
  }
  let sum = 0;
  for (const line of lines) {
    if (!Number.isSafeInteger(line.amountPaisa) || line.amountPaisa === 0) {
      throw new Error(
        `Ledger amounts are whole, non-zero paisa, got ${line.amountPaisa}`,
      );
    }
    sum += line.amountPaisa;
  }
  if (sum !== 0) {
    throw new Error(`A transfer's lines must sum to zero, got ${sum}`);
  }
}
