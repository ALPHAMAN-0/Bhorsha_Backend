'use client';

import Link from 'next/link';
import {
  type ChangeEvent,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from 'react';
import { useAction } from '@/hooks/useAction';
import { useLoad } from '@/hooks/useLoad';
import { api } from '@/lib/client';
import {
  nextPaper,
  paperDetail,
  paperGroups,
  paperInSentence,
  paperName,
  paperStatusWords,
  rejectedNews,
} from '@/lib/papers';
import { readyToSend } from '@/lib/photo';
import type {
  PaperItem,
  Papers,
  PaperStatus,
  PaperType,
  Vehicle,
} from '@/lib/types';
import { useDriver } from './DriverProvider';
import { Icon, type IconName } from './Icon';
import { ErrorText } from './ui';

/** The papers a driver must send, and what the Bhorsha team said about each (R6). */
export function PapersPage() {
  const { data, error, reload } = useLoad(async () => {
    const [papers, vehicles] = await Promise.all([
      api.papers(),
      api.vehicles(),
    ]);
    return { papers, vehicles };
  });

  return (
    <div className="docs">
      <ErrorText>{error}</ErrorText>
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <Checklist
          papers={data.papers}
          vehicles={data.vehicles}
          onSent={reload}
        />
      )}
    </div>
  );
}

function Checklist({
  papers,
  vehicles,
  onSent,
}: {
  papers: Papers;
  vehicles: Vehicle[];
  onSent: () => Promise<void>;
}) {
  const { profile } = useDriver();
  const { approved, required, checklist, documents } = papers;
  const rejected = rejectedNews(checklist);
  const next = nextPaper(checklist);

  return (
    <>
      <section className="docs-progress">
        <h2>
          {approved} of {required} approved
        </h2>
        <progress
          aria-label="Documents approved"
          value={approved}
          max={required}
        />
        <p>
          {approved >= required
            ? 'All your documents are approved.'
            : profile?.verification === 'VERIFIED'
              ? 'You can go online. Send a clear photo or a PDF of what is left.'
              : `You can go online once all ${required} are approved.`}
        </p>
      </section>
      {rejected && (
        <div className="alert">
          <Icon name="shieldAlert" />
          <div>
            <strong>{rejected.title}</strong>
            <p>{rejected.text}</p>
          </div>
        </div>
      )}
      {vehicles.length === 0 && (
        <p className="notice">
          Add your vehicle too: its papers are needed.{' '}
          <Link href="/vehicles/">Add a vehicle</Link>
        </p>
      )}
      {paperGroups(checklist, vehicles).map((group) => (
        <section key={group.key}>
          <h3>{group.title}</h3>
          <ul className="docs-list">
            {group.items.map((item) => (
              <Paper
                key={item.type}
                item={item}
                detail={paperDetail(item, documents)}
                onSent={onSent}
              />
            ))}
          </ul>
        </section>
      ))}
      {next && (
        <div className="docs-next">
          <SendPaper
            key={`${next.type}-${next.vehicle_id}`}
            item={next}
            onSent={onSent}
          >
            <Icon name="camera" />
            {next.status === 'REJECTED'
              ? `Retake ${paperInSentence(next.type)} photo`
              : `Send ${paperInSentence(next.type)}`}
          </SendPaper>
        </div>
      )}
    </>
  );
}

const ICONS: Record<PaperType, IconName> = {
  DRIVING_LICENCE: 'idCard',
  NATIONAL_ID: 'person',
  VEHICLE_REGISTRATION: 'car',
  FITNESS_CERTIFICATE: 'shield',
  TAX_TOKEN: 'file',
};

const BADGES: Record<PaperStatus, string> = {
  APPROVED: 'badge online',
  PENDING: 'badge warn',
  REJECTED: 'badge bad',
  MISSING: 'badge',
};

/** One paper: a tap opens what was sent, why it was rejected and sending a new one. */
function Paper({
  item,
  detail,
  onSent,
}: {
  item: PaperItem;
  detail: string | null;
  onSent: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const name = paperName(item.type);

  return (
    <li>
      <button
        type="button"
        className="doc"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        <span className="tile">
          <Icon name={ICONS[item.type] ?? 'file'} />
        </span>
        <span className="doc-text">
          <strong>{name}</strong>
          {detail && <span>{detail}</span>}
        </span>
        <span className={BADGES[item.status] ?? 'badge'}>
          {paperStatusWords(item.status)}
        </span>
        <Icon name="down" />
      </button>
      <div id={panelId} className="doc-panel" hidden={!open}>
        {item.review_note && (
          <p className={item.status === 'REJECTED' ? 'error' : 'muted'}>
            {item.review_note}
          </p>
        )}
        <div className="buttons">
          {item.document_id !== null && (
            <SeePaper documentId={item.document_id} name={name} />
          )}
          <SendPaper item={item} onSent={onSent} className="secondary">
            {item.status === 'MISSING' ? 'Send it' : 'Send a new one'}
            <span className="sr-only">: {name}</span>
          </SendPaper>
        </div>
      </div>
    </li>
  );
}

/** Chooses a photo or a PDF of a paper and sends it. */
function SendPaper({
  item,
  className = '',
  children,
  onSent,
}: {
  item: PaperItem;
  className?: string;
  children: ReactNode;
  onSent: () => Promise<void>;
}) {
  const { busy, error, run } = useAction();

  function send(event: ChangeEvent<HTMLInputElement>) {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) {
      return;
    }
    void run(async () => {
      await api.uploadPaper(
        item.type,
        item.vehicle_id,
        await readyToSend(file),
      );
      await onSent();
    }).finally(() => {
      input.value = ''; // so the same file can be chosen again
    });
  }

  return (
    <div className="send">
      <label className={`button ${className}`}>
        {busy ? 'Sending…' : children}
        <input
          type="file"
          className="sr-only"
          accept="image/jpeg,image/png,application/pdf"
          disabled={busy}
          onChange={send}
        />
      </label>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

/** Papers are private: they are read with the login, not from an open address. */
function SeePaper({ documentId, name }: { documentId: number; name: string }) {
  const [file, setFile] = useState<{ url: string; isPhoto: boolean } | null>(
    null,
  );
  const { busy, error, run } = useAction();

  useEffect(
    () => () => {
      if (file) {
        URL.revokeObjectURL(file.url);
      }
    },
    [file],
  );

  function toggle() {
    if (file) {
      setFile(null);
      return;
    }
    void run(async () => {
      const blob = await api.paperFile(documentId);
      setFile({
        url: URL.createObjectURL(blob),
        isPhoto: blob.type.startsWith('image/'),
      });
    });
  }

  return (
    <>
      <button
        type="button"
        className="secondary"
        disabled={busy}
        aria-expanded={file !== null}
        onClick={toggle}
      >
        {file ? 'Hide' : 'See it'}
        <span className="sr-only">: {name}</span>
      </button>
      {file?.isPhoto && (
        <img
          className="paper"
          src={file.url}
          alt={`Your ${name.toLowerCase()}`}
        />
      )}
      {file && !file.isPhoto && (
        <a
          className="button secondary"
          href={file.url}
          target="_blank"
          rel="noreferrer"
        >
          Open the PDF
        </a>
      )}
      <ErrorText>{error}</ErrorText>
    </>
  );
}
