import type { Metadata } from 'next';
import { SharePage } from '@/components/SharePage';

export const metadata: Metadata = { title: 'Share' };

export default function Page() {
  return <SharePage />;
}
