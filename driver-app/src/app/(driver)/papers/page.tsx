import type { Metadata } from 'next';
import { PapersPage } from '@/components/PapersPage';

export const metadata: Metadata = { title: 'Documents' };

export default function Page() {
  return <PapersPage />;
}
