'use client';

import { useLoad } from '@/hooks/useLoad';
import { api } from '@/lib/client';
import { balanceWords, periodStart, wholeTk } from '@/lib/money';

/** Today in three numbers. The Earnings page has the rest, and says when it cannot be read. */
export function TodayStats() {
  const { data } = useLoad(async () =>
    api.earnings(periodStart('today', Date.now())),
  );
  if (!data) {
    return null;
  }
  const { rideEarnings, netTk } = data.earnings;
  const balance = balanceWords(netTk);
  return (
    <dl className="stats">
      <div>
        <dt>Cash today</dt>
        <dd>{wholeTk(rideEarnings.netCashEarningsTk)}</dd>
      </div>
      <div>
        <dt>Cash rides</dt>
        <dd>{rideEarnings.cashRideCount}</dd>
      </div>
      <div>
        <dt>{balance.label}</dt>
        <dd>{wholeTk(balance.amountTk)}</dd>
      </div>
    </dl>
  );
}
