'use client';

import Link from 'next/link';
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { formatWait } from '@/lib/clock';
import { helpFor } from '@/lib/messages';

/** What went wrong, read out at once, with a link to where the driver can sort it out. */
export function ErrorText({ children }: { children: string | null }) {
  if (!children) {
    return null;
  }
  const help = helpFor(children);
  return (
    <p className="error" role="alert">
      {children}
      {help && (
        <>
          {' '}
          <Link href={help.href}>{help.label}</Link>
        </>
      )}
    </p>
  );
}

/** Time left, as "12 s" or "4:05". Screen readers can read it but don't call out every second. */
export function TimeLeft({ seconds }: { seconds: number }) {
  return (
    <span className="time" role="timer">
      {seconds < 60 ? `${seconds} s` : formatWait(seconds)}
    </span>
  );
}

const RING = 2 * Math.PI * 30;

/** The same time left as a ring that empties, for a question that waits only seconds. */
export function TimeRing({ seconds, of }: { seconds: number; of: number }) {
  const left = of > 0 ? Math.min(1, Math.max(0, seconds / of)) : 0;
  return (
    <span className="ring" role="timer" aria-label={`${seconds} seconds left`}>
      <svg viewBox="0 0 68 68" aria-hidden="true">
        <circle cx="34" cy="34" r="30" />
        <circle
          cx="34"
          cy="34"
          r="30"
          className="left"
          strokeDasharray={`${left * RING} ${RING}`}
        />
      </svg>
      <span aria-hidden="true">
        {seconds < 60 ? seconds : formatWait(seconds)}
      </span>
    </span>
  );
}

interface ConfirmProps {
  children: ReactNode;
  question: string;
  yes: string;
  no?: string;
  className?: string;
  disabled?: boolean;
  onConfirm: () => void;
}

/** A button that asks first, in the page. Escape or "no" closes the question. */
export function ConfirmButton({
  children,
  question,
  yes,
  no = 'No, go back',
  className = 'secondary',
  disabled = false,
  onConfirm,
}: ConfirmProps) {
  const [asking, setAsking] = useState(false);
  const questionId = useId();
  const noButton = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);

  useEffect(() => {
    if (asking) {
      noButton.current?.focus();
    } else if (wasAsking.current) {
      trigger.current?.focus();
    }
    wasAsking.current = asking;
  }, [asking]);

  if (!asking) {
    return (
      <button
        ref={trigger}
        type="button"
        className={className}
        disabled={disabled}
        onClick={() => setAsking(true)}
      >
        {children}
      </button>
    );
  }
  return (
    <div
      className="ask"
      role="group"
      aria-labelledby={questionId}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          setAsking(false);
        }
      }}
    >
      <p id={questionId}>{question}</p>
      <div className="buttons">
        <button
          ref={noButton}
          type="button"
          className="secondary"
          onClick={() => setAsking(false)}
        >
          {no}
        </button>
        <button
          type="button"
          className="danger"
          onClick={() => {
            setAsking(false);
            onConfirm();
          }}
        >
          {yes}
        </button>
      </div>
    </div>
  );
}
