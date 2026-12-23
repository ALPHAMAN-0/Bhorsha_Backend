'use client';

import { type FormEvent, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useLoad } from '@/hooks/useLoad';
import { api } from '@/lib/client';
import { serverClock } from '@/lib/clock';
import { formatDateTime } from '@/lib/messages';
import type { Strike, Suspension } from '@/lib/types';
import { ErrorText, SubPage } from './ui';

interface Case {
  suspension: Suspension;
  strikes: Strike[];
}

async function loadCases(): Promise<Case[]> {
  const suspensions = await api.suspensions();
  return Promise.all(
    suspensions.map(async (suspension) => ({
      suspension,
      strikes: await Promise.all(suspension.strikeIds.map(api.strike)),
    })),
  );
}

/** Suspensions, the strikes behind them, and an appeal against a strike. */
export function StrikesPage() {
  const { data: cases, error } = useLoad(loadCases);
  return (
    <SubPage title="Suspensions">
      <ErrorText>{error}</ErrorText>
      {!cases && !error && <p className="muted">Loading…</p>}
      {cases?.length === 0 && <p>You have never been suspended. Keep it up.</p>}
      {cases?.map(({ suspension, strikes }) => (
        <section key={suspension.id} className="card">
          <h2>{endWords(suspension)}</h2>
          <p>
            {suspension.strikeCount} strikes that count at the same time suspend
            you.
          </p>
          <p className="muted">Since {formatDateTime(suspension.startsAt)}</p>
          <h3>Why</h3>
          <ul className="list">
            {strikes.map((strike) => (
              <StrikeItem key={strike.id} strike={strike} />
            ))}
          </ul>
        </section>
      ))}
    </SubPage>
  );
}

function endWords(suspension: Suspension): string {
  if (suspension.active) {
    return `Suspended until ${formatDateTime(suspension.endsAt)}`;
  }
  return suspension.liftedAt
    ? `Ended early, ${formatDateTime(suspension.liftedAt)}`
    : `Ended ${formatDateTime(suspension.endsAt)}`;
}

function strikeWords(strike: Strike): string {
  switch (strike.status) {
    case 'OVERTURNED':
      return 'Taken back after an appeal.';
    case 'REVOKED':
      return 'Taken back.';
    default:
      return Date.parse(strike.expires_at) > serverClock.now()
        ? `Counts until ${formatDateTime(strike.expires_at)}.`
        : 'No longer counts.';
  }
}

function StrikeItem({ strike }: { strike: Strike }) {
  return (
    <li>
      <strong>{strike.reason}</strong>
      <span className="muted">
        {formatDateTime(strike.issued_at)}. {strikeWords(strike)}
      </span>
      {strike.status === 'ACTIVE' && <AppealForm strikeId={strike.id} />}
    </li>
  );
}

function AppealForm({ strikeId }: { strikeId: number }) {
  const [statement, setStatement] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useAction();

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      await api.appeal(strikeId, statement.trim());
      setSent(true);
    });
  }

  if (sent) {
    return <p role="status">Your appeal is sent. The Bhorsha team reads it.</p>;
  }
  return (
    <details>
      <summary>This is not fair</summary>
      <form className="stack" onSubmit={send}>
        <label>
          Tell us what happened
          <textarea
            required
            rows={4}
            maxLength={4000}
            value={statement}
            onChange={(e) => setStatement(e.target.value)}
          />
        </label>
        <ErrorText>{error}</ErrorText>
        <button type="submit" disabled={busy}>
          Send appeal
        </button>
      </form>
    </details>
  );
}
