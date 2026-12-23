import type { Metadata } from 'next';
import { PaymentReturnPage } from '@/components/PaymentReturnPage';

export const metadata: Metadata = { title: 'Your payment' };

export default function Page() {
  return <PaymentReturnPage />;
}
