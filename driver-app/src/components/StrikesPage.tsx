'use client';

import { type FormEvent, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useLoad } from '@/hooks/useLoad';
import { api } from '@/lib/client';
import { serverClock } from '@/lib/clock';
import { formatDateTime } from '@/lib/messages';
import { appealWords, strikeWords } from '@/lib/strikes';
import type { Strike, Suspension } from '@/lib/types';
import { useDriver } from './DriverProvider';
import { ErrorText, SubPage } from './ui';

/** The driver's strikes, an appeal against one, and the suspensions they led to. */
export function StrikesPage() {
  const { data, error, reload } = useLoad(() =>
    Promise.all([api.strikes(), api.suspensions()]),
  );
  const [strikes, suspensions] = data ?? [];
  const past = suspensions?.filter((suspension) => !suspension.active);
  return (
    <SubPage title="Strikes">
      <ErrorText>{error}</ErrorText>
      {!data && !error && <p className="muted">Loading…</p>}
      {suspensions
        ?.filter((suspension) => suspension.active)
        .map((suspension) => (
          <section key={suspension.id} className="card strong">
            <h2>Suspended until {formatDateTime(suspension.endsAt)}</h2>
            <p>
              You got {suspension.strikeCount} strikes that count at the same
              time. If one is not fair, tell us below.
            </p>
          </section>
        ))}
      {strikes?.length === 0 && <p>You have no strikes. Keep it up.</p>}
      {strikes && strikes.length > 0 && (
        <section className="card">
          <h2>Your strikes</h2>
          <p className="muted">
            A strike follows a complaint that the Bhorsha team found true.
            Strikes that count at the same time can suspend you.
          </p>
          <ul className="list">
            {strikes.map((strike) => (
              <StrikeItem key={strike.id} strike={strike} onAppealed={reload} />
            ))}
          </ul>
        </section>
      )}
      {past && past.length > 0 && (
        <section className="card">
          <h2>Past suspensions</h2>
          <ul className="plain-list">
            {past.map((suspension) => (
              <li key={suspension.id}>{pastWords(suspension)}</li>
            ))}
          </ul>
        </section>
      )}
    </SubPage>
  );
}

function pastWords({ startsAt, endsAt, liftedAt }: Suspension): string {
  const end = formatDateTime(liftedAt ?? endsAt);
  return `${formatDateTime(startsAt)} to ${end}${liftedAt ? ', ended early' : ''}`;
}

function StrikeItem({
  strike,
  onAppealed,
}: {
  strike: Strike;
  onAppealed: () => Promise<void>;
}) {
  return (
    <li>
      <strong>{strike.reason}</strong>
      <span className="muted">
        {formatDateTime(strike.issued_at)}.{' '}
        {strikeWords(strike, serverClock.now())}
      </span>
      {strike.appeal && <p>{appealWords(strike.appeal)}</p>}
      {!strike.appeal && strike.status === 'ACTIVE' && (
        <AppealForm strikeId={strike.id} onSent={onAppealed} />
      )}
    </li>
  );
}

function AppealForm({
  strikeId,
  onSent,
}: {
  strikeId: number;
  onSent: () => Promise<void>;
}) {
  const { say } = useDriver();
  const [statement, setStatement] = useState('');
  const { busy, error, run } = useAction();

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      await api.appeal(strikeId, statement.trim());
      say('Your appeal is sent.');
      await onSent();
    });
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
