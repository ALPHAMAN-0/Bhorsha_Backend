import type { ReactNode } from 'react';
import { Logo } from '@/components/Logo';

/** Signing in, signing up and a new password: nothing around the form but the logo. */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="auth">
      <Logo />
      {children}
    </main>
  );
}
