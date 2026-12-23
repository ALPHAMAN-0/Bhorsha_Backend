import type { Metadata } from 'next';
import { TripsPage } from '@/components/TripsPage';

export const metadata: Metadata = { title: 'Past rides' };

export default function Page() {
  return <TripsPage />;
}
