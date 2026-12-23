'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { api } from '@/lib/client';
import type { SosAnswer } from '@/lib/types';
import { useDriver } from './DriverProvider';
import { ErrorText } from './ui';

/** Help in two taps on every page: call 999, or text the emergency contact a live link. */
export function Sos() {
  const { ride, heartbeat, wantLocation } = useDriver();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<SosAnswer | null>(null);
  const { busy, error, setError, run } = useAction();

  useEffect(() => (open ? wantLocation() : undefined), [open, wantLocation]);

  function show() {
    setSent(null);
    setError(null);
    setOpen(true);
    dialog.current?.showModal();
  }

  return (
    <>
      <button type="button" className="danger sos" onClick={show}>
        SOS
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="sos-title"
        onClose={() => setOpen(false)}
      >
        <h2 id="sos-title">Do you need help?</h2>
        <a className="button danger" href="tel:999">
          Call 999
        </a>
        {sent ? (
          <SentCard answer={sent} onLeave={() => dialog.current?.close()} />
        ) : (
          <>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                void run(async () =>
                  setSent(await api.sos(heartbeat.point, ride?.id ?? null)),
                )
              }
            >
              {busy ? 'Sending…' : 'Send SOS'}
            </button>
            <p className="muted">
              SOS tells the Bhorsha team, and texts your emergency contact a
              link to follow you live.
            </p>
          </>
        )}
        <ErrorText>{error}</ErrorText>
        <button
          type="button"
          className="secondary"
          onClick={() => dialog.current?.close()}
        >
          Close
        </button>
      </dialog>
    </>
  );
}

function SentCard({
  answer: { sms, tracking_url },
  onLeave,
}: {
  answer: SosAnswer;
  onLeave: () => void;
}) {
  return (
    <div role="status">
      <p>
        <strong>SOS sent.</strong> The Bhorsha team knows.{' '}
        {sms.status === 'SENT' && `We texted ${sms.to ?? 'your contact'}.`}
        {sms.status === 'FAILED' &&
          'The text to your emergency contact did not go out.'}
        {sms.status === 'NO_CONTACT' && (
          <>
            Nobody got a text: you have no emergency contact.{' '}
            <Link href="/account/" onClick={onLeave}>
              Add one
            </Link>
          </>
        )}
      </p>
      <p>
        <a
          href={`sms:?body=${encodeURIComponent(`I need help. Follow me live: ${tracking_url}`)}`}
        >
          Text the live link to someone yourself
        </a>
      </p>
    </div>
  );
}
