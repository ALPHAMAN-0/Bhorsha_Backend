import type { Metadata } from 'next';
import { StrikesPage } from '@/components/StrikesPage';

export const metadata: Metadata = { title: 'Strikes' };

export default function Page() {
  return <StrikesPage />;
}
