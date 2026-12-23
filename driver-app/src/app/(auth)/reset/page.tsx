import type { Metadata } from 'next';
import { ResetPage } from '@/components/AuthPages';

export const metadata: Metadata = { title: 'New password' };

export default function Page() {
  return <ResetPage />;
}
