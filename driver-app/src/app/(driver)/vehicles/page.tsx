import type { Metadata } from 'next';
import { VehiclesPage } from '@/components/VehiclesPage';

export const metadata: Metadata = { title: 'Your vehicles' };

export default function Page() {
  return <VehiclesPage />;
}
