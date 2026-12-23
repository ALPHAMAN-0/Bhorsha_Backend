'use client';

import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useLoad } from '@/hooks/useLoad';
import { ApiError } from '@/lib/api';
import { api, endSession } from '@/lib/client';
import { toBdPhone } from '@/lib/phone';
import type { EmergencyContact } from '@/lib/types';
import { useDriver } from './DriverProvider';
import { ConfirmButton, ErrorText } from './ui';

const PAGES = [
  {
    href: '/papers/',
    label: 'Your papers',
    about: 'Licence, ID, vehicle papers',
  },
  {
    href: '/vehicles/',
    label: 'Your vehicles',
    about: 'Add, change or remove',
  },
  { href: '/trips/', label: 'Past rides', about: 'Fares and ratings' },
  { href: '/strikes/', label: 'Suspensions', about: 'Why, how long, appeal' },
];

export function AccountPage() {
  const { session, profile } = useDriver();
  return (
    <>
      <h1>Account</h1>
      <section className="card">
        <h2>{session.name}</h2>
        {profile && <p className="muted">Licence {profile.licenceNo}</p>}
        <ul className="links">
          {PAGES.map(({ href, label, about }) => (
            <li key={href}>
              <Link href={href}>
                <strong>{label}</strong>
                <span className="muted">{about}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <EmergencyContactCard />
      <LogOut />
    </>
  );
}

/* ------------------------------------------------- emergency contact (S6) */

function EmergencyContactCard() {
  const { data, error, reload } = useLoad(async () => ({
    contact: await api.emergencyContact(),
  }));
  const [editing, setEditing] = useState(false);
  const { busy, error: removeError, run } = useAction();
  const contact = data?.contact ?? null;

  function remove() {
    void run(async () => {
      await api.removeEmergencyContact();
      await reload();
    });
  }

  return (
    <section className="card">
      <h2>Emergency contact</h2>
      <p className="muted">
        Gets a text with a live link when you send an SOS.
      </p>
      <ErrorText>{error ?? removeError}</ErrorText>
      {data && (contact === null || editing) && (
        <ContactForm
          contact={contact}
          onCancel={contact && (() => setEditing(false))}
          onSaved={async () => {
            await reload();
            setEditing(false);
          }}
        />
      )}
      {contact && !editing && (
        <>
          <p>
            <strong>{contact.name}</strong>
            {contact.relation && ` (${contact.relation})`}
            <br />
            {contact.phone}
          </p>
          <div className="buttons">
            <ConfirmButton
              question={`Remove ${contact.name}? Nobody gets a text when you send an SOS.`}
              yes="Yes, remove"
              no="No, keep"
              disabled={busy}
              onConfirm={remove}
            >
              Remove
            </ConfirmButton>
            <button
              type="button"
              className="secondary"
              onClick={() => setEditing(true)}
            >
              Change
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function ContactForm({
  contact,
  onCancel,
  onSaved,
}: {
  contact: EmergencyContact | null;
  onCancel: (() => void) | null;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(contact?.name ?? '');
  const [phone, setPhone] = useState(contact?.phone ?? '');
  const [relation, setRelation] = useState(contact?.relation ?? '');
  const { busy, error, run } = useAction();

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      await api.saveEmergencyContact({
        name: name.trim(),
        phone: toBdPhone(phone),
        relation: relation.trim() || undefined,
      });
      await onSaved();
    });
  }

  return (
    <form className="stack" onSubmit={save}>
      <label>
        Name
        <input
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        Phone
        <input
          type="tel"
          required
          placeholder="01XXXXXXXXX"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
      </label>
      <label>
        Who are they to you? (optional)
        <input
          maxLength={40}
          placeholder="Brother"
          value={relation}
          onChange={(e) => setRelation(e.target.value)}
        />
      </label>
      <ErrorText>{error}</ErrorText>
      <div className="buttons">
        {onCancel && (
          <button type="button" className="secondary" onClick={onCancel}>
            Go back
          </button>
        )}
        <button type="submit" disabled={busy}>
          Save contact
        </button>
      </div>
    </form>
  );
}

/* ----------------------------------------------------------------- log out */

function LogOut() {
  const { online, ride, setStatus } = useDriver();
  const { busy, error, run } = useAction();

  function logOut() {
    void run(async () => {
      if (online) {
        // Logging out alone leaves the driver online, and rides would still be offered to them.
        await setStatus('OFFLINE');
      }
      try {
        await api.logout();
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          throw err;
        }
      }
      endSession('You are logged out.');
    });
  }

  return (
    <>
      <ErrorText>{error}</ErrorText>
      <ConfirmButton
        question={
          ride
            ? 'You are on a ride. Log out anyway? You cannot see or finish it until you log in again.'
            : online
              ? 'Go offline and log out?'
              : 'Log out of this phone?'
        }
        yes="Yes, log out"
        no="No, stay"
        disabled={busy}
        onConfirm={logOut}
      >
        Log out
      </ConfirmButton>
    </>
  );
}
