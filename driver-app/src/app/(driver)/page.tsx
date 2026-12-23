import type { Metadata } from 'next';
import { DrivePage } from '@/components/DrivePage';

export const metadata: Metadata = { title: 'Drive' };

export default function Page() {
  return <DrivePage />;
}
