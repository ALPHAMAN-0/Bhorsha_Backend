import type { Metadata } from 'next';
import { SignUpPage } from '@/components/AuthPages';

export const metadata: Metadata = { title: 'Sign up' };

export default function Page() {
  return <SignUpPage />;
}
