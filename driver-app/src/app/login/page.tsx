'use client';

import { type FormEvent, useEffect, useState } from 'react';
import { messageOf } from '@/lib/api';
import { api } from '@/lib/client';
import { loadSession, saveSession } from '@/lib/session';

/** Drivers log in with their phone number and password. */
export default function LoginPage() {
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (loadSession()) {
      window.location.replace('/');
      return;
    }
    if (new URLSearchParams(window.location.search).has('expired')) {
      setNotice('Your login has expired. Please log in again.');
    }
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.login(phone.trim(), password);
      if (result.user.role !== 'DRIVER') {
        setError('This app is for drivers. Riders use the Bhorsha rider app.');
        return;
      }
      saveSession({
        token: result.accessToken,
        userId: result.user.id,
        name: result.user.fullName,
      });
      window.location.replace('/');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2>Bhorsha Driver — log in</h2>
      {notice && <p className="notice">{notice}</p>}
      <label>
        Phone
        <input
          type="tel"
          autoComplete="tel"
          placeholder="+8801XXXXXXXXX"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          required
        />
      </label>
      <label>
        Password
        <input
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </label>
      {error && <p className="error">{error}</p>}
      <button type="submit" disabled={busy}>
        {busy ? 'Logging in…' : 'Log in'}
      </button>
    </form>
  );
}
