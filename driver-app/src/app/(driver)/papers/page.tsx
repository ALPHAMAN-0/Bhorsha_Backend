import type { Metadata } from 'next';
import { PapersPage } from '@/components/PapersPage';

export const metadata: Metadata = { title: 'Your papers' };

export default function Page() {
  return <PapersPage />;
}
