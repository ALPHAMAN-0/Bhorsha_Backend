/**
 * Swagger request examples for the payment endpoints, like trust/api-docs.ts. Every example
 * works when sent from Swagger UI with PAYMENT_PROVIDER=fake.
 */
export const CONFIRM_EXAMPLES = {
  success: { summary: 'Back from the checkout, paid', value: { status: 'success' } },
  cancel: { summary: 'The payer cancelled at the checkout', value: { status: 'cancel' } },
};

export const REFUND_EXAMPLES = {
  full: { summary: 'Give back Tk 50', value: { amountTk: 50, reason: 'The driver cancelled after the rider paid' } },
  case: {
    summary: 'Refund that settles a support case',
    value: { amountTk: 20, reason: 'Overcharged: the driver took a longer route', caseId: 1 },
  },
};
