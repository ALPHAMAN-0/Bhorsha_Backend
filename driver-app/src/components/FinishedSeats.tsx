'use client';

import { type FormEvent, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { api } from '@/lib/client';
import type { FinishedSeat } from '@/lib/finished';
import { formatTk } from '@/lib/rides';
import { RateRider } from './RateRider';
import { ErrorText } from './ui';

interface Props {
  seats: FinishedSeat[];
  onChange: (seat: FinishedSeat) => void;
  onDone: (seat: FinishedSeat) => void;
}

/** After a drop-off: the cash to take, change that couldn't be given, and the rating. */
export function FinishedSeats({ seats, onChange, onDone }: Props) {
  return seats.map((seat) => (
    <section key={seat.passengerId} className="card strong">
      <h2>{seat.rider} is dropped off</h2>
      <CashToTake seat={seat} />
      {seat.changeTk === undefined ? (
        <OwedChange seat={seat} onChange={onChange} />
      ) : (
        <p>
          {formatTk(seat.changeTk)} change went to {seat.rider}&apos;s Bhorsha
          credit. You owe it to Bhorsha instead.
        </p>
      )}
      {seat.stars === undefined ? (
        <RateRider
          rideId={seat.rideId}
          riderId={seat.riderId}
          rider={seat.rider}
          onRated={(stars) => onChange({ ...seat, stars })}
        />
      ) : (
        <p>
          You gave {seat.rider} {'★'.repeat(seat.stars)}
        </p>
      )}
      <button type="button" onClick={() => onDone(seat)}>
        Done
      </button>
    </section>
  ));
}

function CashToTake({ seat }: { seat: FinishedSeat }) {
  if (seat.cashTk === null) {
    return (
      <p className="notice">
        The amount to take did not reach your phone. The fare is{' '}
        {formatTk(seat.fareTk)}: take that in cash, less anything the rider paid
        by bKash.
      </p>
    );
  }
  const parts = [
    `Fare ${formatTk(seat.fareTk)}`,
    seat.bkashTk > 0 && `paid by bKash ${formatTk(seat.bkashTk)}`,
    seat.creditTk > 0 && `credit used ${formatTk(seat.creditTk)}`,
    seat.feesTk > 0 && `old fee ${formatTk(seat.feesTk)}`,
  ].filter(Boolean);
  return (
    <>
      <p className="big" role="status">
        {seat.cashTk > 0
          ? `Take ${formatTk(seat.cashTk)} cash`
          : 'No cash to take'}
      </p>
      <p className="muted">{parts.join(' · ')}</p>
      {seat.jamTk > 0 && (
        <p>Bhorsha pays you {formatTk(seat.jamTk)} more for the traffic jam.</p>
      )}
    </>
  );
}

function OwedChange({
  seat,
  onChange,
}: {
  seat: FinishedSeat;
  onChange: (seat: FinishedSeat) => void;
}) {
  const [amount, setAmount] = useState('');
  const { busy, error, run } = useAction();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const { changeTk } = await api.recordChange(
        seat.rideId,
        seat.passengerId,
        Number(amount),
      );
      onChange({ ...seat, changeTk });
    });
  }

  return (
    <details>
      <summary>No change to give back?</summary>
      <form className="stack" onSubmit={save}>
        <label>
          How much do you still owe {seat.rider}? (Tk)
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
        <p className="muted">
          {seat.rider} gets it as credit for a next ride, and you pay it to
          Bhorsha.
        </p>
        <ErrorText>{error}</ErrorText>
        <button type="submit" className="secondary" disabled={busy}>
          Save change
        </button>
      </form>
    </details>
  );
}
