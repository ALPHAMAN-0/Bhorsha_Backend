'use client';

import Link from 'next/link';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useNow } from '@/hooks/useNow';
import { api } from '@/lib/client';
import { formatWait, secondsUntil } from '@/lib/clock';
import { toBdPhone } from '@/lib/phone';
import {
  keepLoginNote,
  loadSession,
  saveSession,
  takeLoginNote,
} from '@/lib/session';
import type { OtpPurpose } from '@/lib/types';
import { Icon } from './Icon';
import { ErrorText } from './ui';

/** Logs the driver in on this browser and opens a page of the app. */
async function logIn(phone: string, password: string, next = '/') {
  const result = await api.login(phone, password);
  if (result.user.role !== 'DRIVER') {
    throw new Error(
      'This app is for drivers. Riders use the Bhorsha rider app.',
    );
  }
  saveSession({
    token: result.accessToken,
    refreshToken: result.refreshToken,
    userId: result.user.id,
    name: result.user.fullName,
  });
  window.location.replace(next);
}

export function LoginPage() {
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  useEffect(() => {
    if (loadSession()) {
      window.location.replace('/');
      return;
    }
    const told = takeLoginNote();
    if (told) {
      setNote(told);
    }
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(() => logIn(toBdPhone(phone), password));
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <div>
        <h1>Welcome back</h1>
        <p className="lead">Sign in to start driving and see your earnings.</p>
      </div>
      {note && (
        <p className="notice" role="status">
          {note}
        </p>
      )}
      <PhoneInput
        value={phone}
        onChange={setPhone}
        hint="Use the number you registered with"
      />
      <PasswordInput value={password} onChange={setPassword} />
      <Link href="/reset/" className="forgot">
        Forgot password?
      </Link>
      <ErrorText>{error}</ErrorText>
      <button type="submit" disabled={busy}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
      <div className="other">
        <p className="lead">New to Bhorsha?</p>
        <Link href="/signup/" className="button outline">
          Create a driver account
        </Link>
      </div>
    </form>
  );
}

/** Takes the number with or without +880 or the first 0: toBdPhone sorts it out. */
function PhoneInput({
  value,
  onChange,
  hint,
}: {
  value: string;
  onChange: (phone: string) => void;
  hint?: string;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id}>Phone number</label>
      <div className="field">
        <span className="prefix" aria-hidden="true">
          +880
        </span>
        <input
          id={id}
          type="tel"
          autoComplete="tel"
          placeholder="1XXX XXXXXX"
          aria-describedby={hint ? `${id}-hint` : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required
        />
      </div>
      {hint && (
        <p id={`${id}-hint`} className="hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/** The password to sign in with, and an eye to check what was typed. */
function PasswordInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (password: string) => void;
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <div>
      <label htmlFor={id}>Password</label>
      <div className="field">
        <input
          id={id}
          type={shown ? 'text' : 'password'}
          autoComplete="current-password"
          autoCapitalize="none"
          spellCheck={false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required
        />
        <button
          type="button"
          className="eye"
          aria-label={shown ? 'Hide password' : 'Show password'}
          onClick={() => setShown(!shown)}
        >
          <Icon name={shown ? 'eyeOff' : 'eye'} />
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------- the texted code */

/** Sends a code to a phone, and says when another one can be asked for. */
function useTextedCode(purpose: OtpPurpose) {
  const [sent, setSent] = useState<{ phone: string; againAt: number } | null>(
    null,
  );
  const { busy, error, run } = useAction();
  const now = useNow(Date.now, sent !== null);

  function send(typedPhone: string) {
    const phone = toBdPhone(typedPhone);
    void run(async () => {
      const { resendAfterSeconds } = await api.sendCode(phone, purpose);
      setSent({ phone, againAt: Date.now() + resendAfterSeconds * 1000 });
    });
  }

  return {
    phone: sent?.phone ?? null,
    againIn: sent ? secondsUntil(sent.againAt, now) : 0,
    busy,
    error,
    send,
    changePhone: () => setSent(null),
  };
}

type TextedCode = ReturnType<typeof useTextedCode>;

function PhoneStep({ code, submit }: { code: TextedCode; submit: string }) {
  const [phone, setPhone] = useState('');
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        code.send(phone);
      }}
    >
      <PhoneInput value={phone} onChange={setPhone} />
      <ErrorText>{code.error}</ErrorText>
      <button type="submit" disabled={code.busy}>
        {submit}
      </button>
    </form>
  );
}

function CodeInput({
  code,
  value,
  onChange,
}: {
  code: TextedCode;
  value: string;
  onChange: (otp: string) => void;
}) {
  return (
    <>
      <p role="status">
        We texted a 6-digit code to {code.phone}.{' '}
        <button type="button" className="plain" onClick={code.changePhone}>
          Change the number
        </button>
      </p>
      <label>
        Code from the text
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          maxLength={6}
          pattern="\d{6}"
          title="6 digits"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required
        />
      </label>
      <button
        type="button"
        className="secondary"
        disabled={code.busy || code.againIn > 0}
        onClick={() => code.phone && code.send(code.phone)}
      >
        {code.againIn > 0
          ? `Send it again in ${formatWait(code.againIn)}`
          : 'Send it again'}
      </button>
      <ErrorText>{code.error}</ErrorText>
    </>
  );
}

function NewPasswordInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (password: string) => void;
}) {
  return (
    <label>
      {label}
      <input
        type="password"
        autoComplete="new-password"
        minLength={8}
        maxLength={72}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
      />
      <span className="muted">At least 8 letters or numbers</span>
    </label>
  );
}

/* ----------------------------------------------------- sign up and reset */

export function SignUpPage() {
  const code = useTextedCode('SIGN_UP');
  return (
    <div className="auth-form">
      <h1>Drive with Bhorsha</h1>
      {code.phone === null ? (
        <>
          <p className="muted">
            We text you a code first, to know the phone is yours.
          </p>
          <PhoneStep code={code} submit="Text me a code" />
        </>
      ) : (
        <SignUpForm code={code} phone={code.phone} />
      )}
      <p>
        Have an account? <Link href="/login/">Sign in</Link>
      </p>
    </div>
  );
}

function SignUpForm({ code, phone }: { code: TextedCode; phone: string }) {
  const [otp, setOtp] = useState('');
  const [fullName, setFullName] = useState('');
  const [licenceNo, setLicenceNo] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      await api.signUp({
        phone,
        otp: otp.trim(),
        fullName: fullName.trim(),
        licenceNo: licenceNo.trim(),
        email: email.trim() || undefined,
        password,
      });
      await logIn(phone, password, '/papers/'); // the next thing a new driver has to do
    });
  }

  return (
    <form className="stack" onSubmit={submit}>
      <CodeInput code={code} value={otp} onChange={setOtp} />
      <label>
        Your name, as on your licence
        <input
          autoComplete="name"
          maxLength={100}
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          required
        />
      </label>
      <label>
        Driving licence number
        <input
          autoCapitalize="characters"
          maxLength={30}
          value={licenceNo}
          onChange={(e) => setLicenceNo(e.target.value)}
          required
        />
      </label>
      <label>
        Email (optional)
        <input
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <NewPasswordInput
        label="Choose a password"
        value={password}
        onChange={setPassword}
      />
      <ErrorText>{error}</ErrorText>
      <button type="submit" disabled={busy}>
        {busy ? 'Signing up…' : 'Sign up'}
      </button>
    </form>
  );
}

export function ResetPage() {
  const code = useTextedCode('PASSWORD_RESET');
  return (
    <div className="auth-form">
      <h1>New password</h1>
      {code.phone === null ? (
        <PhoneStep code={code} submit="Text me a code" />
      ) : (
        <ResetForm code={code} phone={code.phone} />
      )}
      <p>
        <Link href="/login/">Back to sign in</Link>
      </p>
    </div>
  );
}

function ResetForm({ code, phone }: { code: TextedCode; phone: string }) {
  const [otp, setOtp] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      await api.resetPassword(phone, otp.trim(), password);
      keepLoginNote('Your password is changed. Sign in with the new one.');
      window.location.replace('/login/');
    });
  }

  return (
    <form className="stack" onSubmit={submit}>
      <CodeInput code={code} value={otp} onChange={setOtp} />
      <NewPasswordInput
        label="New password"
        value={password}
        onChange={setPassword}
      />
      <ErrorText>{error}</ErrorText>
      <button type="submit" disabled={busy}>
        Save new password
      </button>
    </form>
  );
}
