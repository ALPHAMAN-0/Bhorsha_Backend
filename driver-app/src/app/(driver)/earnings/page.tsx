import type { Metadata } from 'next';
import { EarningsPage } from '@/components/EarningsPage';

export const metadata: Metadata = { title: 'Earnings' };

export default function Page() {
  return <EarningsPage />;
}
