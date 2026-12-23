'use client';

import { type FormEvent, useEffect, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useLoad } from '@/hooks/useLoad';
import { api } from '@/lib/client';
import { formatTime } from '@/lib/messages';
import { areaWords, distanceWords } from '@/lib/places';
import { mapLink } from '@/lib/rides';
import type { FloodReport, Point } from '@/lib/types';
import { useDriver } from './DriverProvider';
import { ErrorText } from './ui';

/** Roads under water, told by drivers and riders: other riders are warned before they book. */
export function FloodPage() {
  const { heartbeat, wantLocation } = useDriver();
  const { point, gpsError } = heartbeat;

  useEffect(() => wantLocation(), [wantLocation]);

  return (
    <>
      <h1>Floods near you</h1>
      {point ? (
        <Floods point={point} />
      ) : (
        <p className="notice" role="status">
          {gpsError ?? 'Looking for your location…'}
        </p>
      )}
    </>
  );
}

function Floods({ point }: { point: Point }) {
  const { say } = useDriver();
  const { data, error, reload } = useLoad(() => api.floodsNear(point), {
    // Look again after about a kilometre, not at every step.
    key: `${point.lat.toFixed(2)},${point.lng.toFixed(2)}`,
    everyMs: 30_000,
  });

  async function vote(report: FloodReport, choice: 'CONFIRM' | 'DENY') {
    await api.voteFlood(report.id, choice, point);
    await reload();
  }

  return (
    <>
      <ReportForm
        onReport={async (note) => {
          await api.reportFlood(point, note);
          say('Thank you. Riders and drivers can see it now.');
          await reload();
        }}
      />
      <ErrorText>{error}</ErrorText>
      {data?.length === 0 && <p className="muted">No floods within 5 km.</p>}
      {data && data.length > 0 && (
        <ul className="list">
          {data.map((report) => (
            <FloodItem key={report.id} report={report} onVote={vote} />
          ))}
        </ul>
      )}
    </>
  );
}

function ReportForm({
  onReport,
}: {
  onReport: (note?: string) => Promise<void>;
}) {
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(() => onReport(note.trim() || undefined)).then(
      (done) => done && setNote(''),
    );
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2>Is the road under water here?</h2>
      <label>
        How is it? (optional)
        <input
          maxLength={120}
          placeholder="Knee-deep, left lane"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <ErrorText>{error}</ErrorText>
      <button type="submit" disabled={busy}>
        Report a flood where I am
      </button>
    </form>
  );
}

function FloodItem({
  report,
  onVote,
}: {
  report: FloodReport;
  onVote: (report: FloodReport, choice: 'CONFIRM' | 'DENY') => Promise<void>;
}) {
  const { busy, error, run } = useAction();
  const more = report.confirmations_needed - report.confirmations;

  return (
    <li>
      <div className="row">
        <strong>{areaWords(report) ?? 'Flood'}</strong>
        <span className={report.confirmed ? 'badge warn' : 'badge'}>
          {report.confirmed ? 'Confirmed' : 'Not sure yet'}
        </span>
      </div>
      {report.note && <span>{report.note}</span>}
      <span className="muted">
        {report.distance_m !== null &&
          `${distanceWords(report.distance_m)} away · `}
        since {formatTime(report.created_at)}
        {!report.confirmed &&
          more > 0 &&
          ` · needs ${more} more to agree`} ·{' '}
        <a href={mapLink(report)} target="_blank" rel="noreferrer">
          Map
        </a>
      </span>
      {report.mine && <span className="muted">You reported this.</span>}
      {report.my_vote && (
        <span className="muted">
          You said: {report.my_vote === 'CONFIRM' ? 'flooded' : 'no water'}.
        </span>
      )}
      {report.voting_open && !report.mine && !report.my_vote && (
        <div className="buttons">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void run(() => onVote(report, 'DENY'))}
          >
            No water
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => onVote(report, 'CONFIRM'))}
          >
            Yes, flooded
          </button>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </li>
  );
}
