import type { Metadata } from 'next';
import { FloodPage } from '@/components/FloodPage';

export const metadata: Metadata = { title: 'Floods near you' };

export default function Page() {
  return <FloodPage />;
}
