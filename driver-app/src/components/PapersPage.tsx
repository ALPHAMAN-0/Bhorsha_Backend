'use client';

import Link from 'next/link';
import { type ChangeEvent, useEffect, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useLoad } from '@/hooks/useLoad';
import { api } from '@/lib/client';
import { paperGroups, paperName, paperStatusWords } from '@/lib/papers';
import { readyToSend } from '@/lib/photo';
import type { PaperItem } from '@/lib/types';
import { ErrorText, SubPage } from './ui';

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
    <SubPage title="Your papers">
      <ErrorText>{error}</ErrorText>
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <>
          <p>
            {data.papers.approved} of {data.papers.required} approved.{' '}
            {data.papers.approved < data.papers.required &&
              'Send a clear photo or a PDF of each.'}
          </p>
          {data.vehicles.length === 0 && (
            <p className="notice">
              Add your vehicle too: its papers are needed.{' '}
              <Link href="/vehicles/">Add a vehicle</Link>
            </p>
          )}
          {paperGroups(data.papers.checklist, data.vehicles).map((group) => (
            <section key={group.key} className="card">
              <h2>{group.title}</h2>
              <ul className="list">
                {group.items.map((item) => (
                  <Paper
                    key={`${item.type}-${item.vehicle_id}`}
                    item={item}
                    onSent={reload}
                  />
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </SubPage>
  );
}

const BADGES: Record<string, string> = {
  APPROVED: 'badge online',
  REJECTED: 'badge bad',
  MISSING: 'badge warn',
};

function Paper({
  item,
  onSent,
}: {
  item: PaperItem;
  onSent: () => Promise<void>;
}) {
  const { busy, error, run } = useAction();
  const name = paperName(item.type);
  const isSent = item.status === 'PENDING' || item.status === 'APPROVED';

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
    <li>
      <div className="row">
        <strong>{name}</strong>
        <span className={BADGES[item.status] ?? 'badge'}>
          {paperStatusWords(item.status)}
        </span>
      </div>
      {item.review_note && (
        <p className={item.status === 'REJECTED' ? 'error' : 'muted'}>
          {item.review_note}
        </p>
      )}
      <div className="buttons">
        {item.document_id !== null && (
          <SeePaper documentId={item.document_id} name={name} />
        )}
        <label className={isSent ? 'button secondary' : 'button'}>
          {busy
            ? 'Sending…'
            : item.status === 'MISSING'
              ? 'Send it'
              : 'Send a new one'}
          <span className="sr-only">: {name}</span>
          <input
            type="file"
            className="sr-only"
            accept="image/jpeg,image/png,application/pdf"
            disabled={busy}
            onChange={send}
          />
        </label>
      </div>
      <ErrorText>{error}</ErrorText>
    </li>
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
