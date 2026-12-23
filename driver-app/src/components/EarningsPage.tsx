'use client';

import { type FormEvent, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useLoad } from '@/hooks/useLoad';
import { api } from '@/lib/client';
import { formatDateTime } from '@/lib/messages';
import {
  entryWords,
  type PeriodName,
  PERIODS,
  periodStart,
  signedTk,
} from '@/lib/money';
import { formatTk } from '@/lib/rides';
import type { Earnings, LedgerEntry, Payment, RideEarnings } from '@/lib/types';
import { ErrorText } from './ui';

/** What the driver made, what they owe Bhorsha, and paying it by bKash. */
export function EarningsPage() {
  const [period, setPeriod] = useState<PeriodName>('today');
  // The balance is the same for every period: it stays while another period loads.
  const [balance, setBalance] = useState<Earnings | null>(null);
  const { data, error, reload } = useLoad(
    async () => {
      const answer = await api.earnings(periodStart(period, Date.now()));
      setBalance(answer.earnings);
      return answer;
    },
    { key: period },
  );

  return (
    <>
      <h1>Earnings</h1>
      <ErrorText>{error}</ErrorText>
      {balance && (
        <BalanceCard earnings={balance} onPaid={() => void reload()} />
      )}
      <div className="chips" role="group" aria-label="Show earnings for">
        {PERIODS.map(({ name, label }) => (
          <button
            key={name}
            type="button"
            aria-pressed={period === name}
            onClick={() => setPeriod(name)}
          >
            {label}
          </button>
        ))}
      </div>
      {data ? (
        <>
          <RidesCard earned={data.earnings.rideEarnings} />
          <Entries
            key={period}
            first={data.earnings.entries}
            firstCursor={data.nextCursor}
            period={period}
          />
        </>
      ) : (
        !error && <p className="muted">Loading…</p>
      )}
    </>
  );
}

function BalanceCard({
  earnings,
  onPaid,
}: {
  earnings: Earnings;
  onPaid: () => void;
}) {
  const { netTk, duesLimitTk, canGoOnline } = earnings;
  const owed = netTk < 0 ? -netTk : 0;
  return (
    <section className="card">
      <h2>
        {netTk === 0
          ? 'You owe nothing'
          : owed > 0
            ? 'You owe Bhorsha'
            : 'Bhorsha owes you'}
      </h2>
      {netTk !== 0 && <p className="big">{formatTk(Math.abs(netTk))}</p>}
      {owed > 0 && (
        <>
          <p className={canGoOnline ? 'muted' : 'notice'}>
            {canGoOnline
              ? `Over ${formatTk(duesLimitTk)} you cannot go online until you pay.`
              : `This is over ${formatTk(duesLimitTk)}. Pay it to go online again.`}
          </p>
          <PayDues key={owed} owed={owed} onPaid={onPaid} />
        </>
      )}
    </section>
  );
}

function PayDues({ owed, onPaid }: { owed: number; onPaid: () => void }) {
  const [amount, setAmount] = useState(String(owed));
  const { data: payments, reload } = useLoad(api.myPayments);
  const { busy, error, run } = useAction();
  const open = payments?.find(
    (payment) =>
      payment.purpose === 'DRIVER_DUES' && payment.status === 'PENDING',
  );

  if (open) {
    return (
      <OpenPayment
        payment={open}
        onClosed={() => {
          void reload();
          onPaid();
        }}
      />
    );
  }

  function pay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const { checkoutUrl } = await api.settleDues(Number(amount));
      if (checkoutUrl) {
        window.location.assign(checkoutUrl);
      } else {
        await reload();
      }
    });
  }

  return (
    <form className="stack" onSubmit={pay}>
      <label>
        How much do you pay now? (Tk)
        <input
          type="number"
          inputMode="decimal"
          min="0.01"
          step="0.01"
          required
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <ErrorText>{error}</ErrorText>
      <button type="submit" disabled={busy}>
        Pay with bKash
      </button>
    </form>
  );
}

/** A payment that was started but not finished: bKash may still have it. */
function OpenPayment({
  payment,
  onClosed,
}: {
  payment: Payment;
  /** It is paid, or it failed: either way the balance is read again. */
  onClosed: () => void;
}) {
  const { busy, error, setError, run } = useAction();

  function check() {
    void run(async () => {
      const { status } = await api.confirmPayment(payment.id);
      if (status === 'PENDING') {
        setError('bKash does not have your payment yet.');
      } else {
        onClosed();
      }
    });
  }

  return (
    <div className="stack">
      <p className="notice">
        You started to pay {formatTk(payment.amountTk)} at{' '}
        {formatDateTime(payment.createdAt)}.
      </p>
      <div className="buttons">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={check}
        >
          I have paid
        </button>
        {payment.checkoutUrl && (
          <a className="button" href={payment.checkoutUrl}>
            Go on paying
          </a>
        )}
      </div>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

function RidesCard({ earned }: { earned: RideEarnings }) {
  const lines: [string, number][] = [
    [
      `Cash you took (${earned.cashRideCount} ${earned.cashRideCount === 1 ? 'ride' : 'rides'})`,
      earned.cashFaresCollectedTk,
    ],
    ['Commission to Bhorsha', -earned.cashCommissionTk],
    ['Jam protection', earned.jamProtectionTk],
    ['Cancellation fees', earned.cancellationFeesEarnedTk],
  ];
  return (
    <section className="card">
      <h2>From your rides</h2>
      <dl className="sums">
        {lines.map(([label, amount]) => (
          <div key={label} className="row">
            <dt>{label}</dt>
            <dd>{formatSum(amount)}</dd>
          </div>
        ))}
        <div className="row total">
          <dt>Cash you keep</dt>
          <dd>{formatTk(earned.netCashEarningsTk)}</dd>
        </div>
      </dl>
    </section>
  );
}

const formatSum = (amount: number) =>
  amount < 0 ? signedTk(amount) : formatTk(amount);

function Entries({
  first,
  firstCursor,
  period,
}: {
  first: LedgerEntry[];
  firstCursor: number | null;
  period: PeriodName;
}) {
  const [more, setMore] = useState<LedgerEntry[]>([]);
  const [cursor, setCursor] = useState(firstCursor);
  const { busy, error, run } = useAction();
  const entries = [...first, ...more];

  function showMore() {
    void run(async () => {
      const next = await api.earnings(
        periodStart(period, Date.now()),
        cursor ?? undefined,
      );
      setMore([...more, ...next.earnings.entries]);
      setCursor(next.nextCursor);
    });
  }

  return (
    <section className="card">
      <h2>Between you and Bhorsha</h2>
      {entries.length === 0 ? (
        <p className="muted">Nothing in this time.</p>
      ) : (
        <ul className="plain-list">
          {entries.map((entry) => (
            <li key={entry.id} className="row">
              <span>
                {entryWords(entry)}
                <br />
                <span className="muted">{formatDateTime(entry.createdAt)}</span>
              </span>
              <strong>{signedTk(entry.amountTk)}</strong>
            </li>
          ))}
        </ul>
      )}
      <ErrorText>{error}</ErrorText>
      {cursor !== null && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={showMore}
        >
          Show more
        </button>
      )}
    </section>
  );
}
