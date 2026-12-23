import type { ReactNode } from 'react';

/** Logging in, signing up and a new password: nothing around the form but the name. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="topbar">
        <span className="brand">Bhorsha Driver</span>
      </header>
      <main className="shell">{children}</main>
    </>
  );
}
