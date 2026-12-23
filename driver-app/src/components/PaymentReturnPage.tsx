'use client';

import Link from 'next/link';
import { useLoad } from '@/hooks/useLoad';
import { api } from '@/lib/client';
import { checkoutStatus, returnedPayment } from '@/lib/money';
import { formatTk } from '@/lib/rides';
import type { Payment } from '@/lib/types';
import { ErrorText } from './ui';

/** Only the API can say whether a payment went through: it asks bKash. */
async function confirmReturned(): Promise<{ payment: Payment | null }> {
  const query = new URLSearchParams(window.location.search);
  const found = returnedPayment(await api.myPayments(), query.get('paymentID'));
  return {
    payment:
      found &&
      (await api.confirmPayment(found.id, checkoutStatus(query.get('status')))),
  };
}

/** Where the bKash checkout sends the driver back to. */
export function PaymentReturnPage() {
  const { data, error, reload } = useLoad(confirmReturned);
  return (
    <>
      <h1>Your payment</h1>
      <section className="card" role="status">
        {data ? (
          <Result payment={data.payment} />
        ) : (
          !error && <p>Asking bKash about your payment…</p>
        )}
        <ErrorText>{error}</ErrorText>
        {(error || data?.payment?.status === 'PENDING') && (
          <button type="button" onClick={() => void reload()}>
            Ask again
          </button>
        )}
        <Link className="button secondary" href="/earnings/">
          See your earnings
        </Link>
      </section>
    </>
  );
}

function Result({ payment }: { payment: Payment | null }) {
  switch (payment?.status) {
    case undefined:
      return <p>We could not find this payment. See your earnings for it.</p>;
    case 'SUCCEEDED':
      return (
        <>
          <p className="big">{formatTk(payment!.amountTk)} is paid</p>
          <p>Thank you. It is taken off what you owe.</p>
        </>
      );
    case 'PENDING':
      return (
        <p>
          bKash has not confirmed {formatTk(payment!.amountTk)} yet. Ask again
          in a minute.
        </p>
      );
    default:
      return (
        <p className="error">
          The payment of {formatTk(payment!.amountTk)} did not go through. You
          can pay again from your earnings.
        </p>
      );
  }
}
