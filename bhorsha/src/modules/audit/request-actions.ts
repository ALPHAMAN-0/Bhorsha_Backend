/**
 * What each endpoint means in plain words, for the officer who reads a case's activity
 * (GET /cases/:id/logs) or the request log (GET /request-logs): "Booked a ride", not
 * "POST /api/v1/rides". Keyed by method and route pattern, without the /api/v1 prefix.
 *
 * request-actions.spec.ts fails when a registered route has no entry, so a new endpoint
 * gets its words here in the same PR.
 */
export const REQUEST_ACTIONS: Readonly<Record<string, string>> = {
  'GET /': 'Health check',

  // identity
  'POST /auth/register': 'Signed up',
  'POST /auth/login': 'Logged in',
  'GET /users': 'Looked at the user list',
  'GET /users/:id': 'Looked at a user',
  'POST /users': 'Created a staff account',
  'PATCH /users/:id': 'Changed a profile',
  'DELETE /users/:id': 'Deactivated a user',
  'GET /drivers': 'Looked at the driver list',
  'PATCH /drivers/:id/verify': 'Approved or rejected a driver',

  // fleet
  'GET /drivers/me': 'Opened their driver profile',
  'PATCH /drivers/me/status': 'Went online or offline',
  'PUT /drivers/me/location': 'Sent their location',
  'POST /vehicles': 'Added a vehicle',
  'GET /vehicles/my': 'Looked at their vehicles',
  'GET /vehicles/:id': 'Looked at a vehicle',
  'PATCH /vehicles/:id': "Changed a vehicle's registration",
  'DELETE /vehicles/:id': 'Removed a vehicle',
  'GET /drivers/me/documents': 'Looked at their driver papers',
  'POST /drivers/me/documents': 'Uploaded a driver paper',
  'GET /drivers/:id/documents': "Looked at a driver's papers",
  'GET /driver-documents': 'Looked at the papers waiting for review',
  'GET /driver-documents/:id/file': 'Opened a driver paper',
  'PATCH /driver-documents/:id': 'Approved or rejected a driver paper',
  'GET /drivers/me/heading-home': 'Checked their heading-home filter',
  'POST /drivers/me/heading-home': 'Turned on heading home',
  'DELETE /drivers/me/heading-home': 'Turned off heading home',

  // pricing
  'GET /fare-rules': 'Looked at the fare rules',
  'GET /fare-rules/history': 'Looked at the fare rule history',
  'PATCH /fare-rules/:id': 'Changed a fare rule',

  // flood
  'GET /zone-rules/active': 'Looked at the zones in force now',
  'POST /zone-rules': 'Created a zone rule',
  'GET /zone-rules': 'Looked at the zone rules',
  'GET /zone-rules/:id': 'Looked at a zone rule',
  'PATCH /zone-rules/:id': 'Changed a zone rule',
  'DELETE /zone-rules/:id': 'Removed a zone rule',
  'POST /flood-reports': 'Reported deep water',
  'GET /flood-reports/nearby': 'Looked for flood reports nearby',
  'POST /flood-reports/:id/votes': 'Confirmed or denied a flood report',
  'GET /flood-reports': 'Looked at all flood reports',
  'DELETE /flood-reports/:id': 'Removed a false flood report',

  // trips
  'GET /rides/quote': 'Checked a fare',
  'POST /rides': 'Booked a ride',
  'GET /rides/my': 'Looked at their rides',
  'GET /rides': 'Looked at all rides',
  'GET /rides/:id': 'Looked at the ride',
  'POST /rides/:id/cancel': 'Cancelled the ride',
  'GET /rides/:id/cancel-fee': 'Checked what cancelling the ride would cost',
  'POST /rides/:id/payment': 'Started paying the fare by bKash',
  'GET /rides/open': 'Looked for ride requests',
  'POST /rides/:id/accept': 'Accepted the ride',
  'POST /rides/:id/arrive': 'Arrived at pickup',
  'POST /rides/:id/passengers/:pid/pickup': 'Picked up a rider with the PIN',
  'POST /rides/:id/passengers/:pid/dropoff': 'Dropped off a rider',
  'POST /rides/:id/passengers/:pid/no-show': 'Marked a rider as a no-show',
  'POST /rides/:id/passengers/:pid/change': "Recorded change they couldn't give",
  'POST /ratings': 'Rated the trip',
  'POST /rides/:id/breakdown': 'Reported a breakdown on the ride',
  'GET /handovers/open': 'Looked for broken-down rides to take over',
  'POST /rides/:id/handover/accept': 'Took over a broken-down ride',
  'GET /rides/:id/handover': "Looked at the ride's handover",
  'POST /rides/:id/chat': 'Wrote in the ride chat',
  'GET /rides/:id/chat': 'Read the ride chat',
  'GET /track/:token': 'Opened an SOS live-tracking link',
  'GET /users/me/gender': 'Looked at their gender for women-only sharing',
  'PUT /users/me/gender': 'Set their gender for women-only sharing',

  // sharing
  'GET /route-offers/nearby': 'Looked for shared rides nearby',
  'GET /route-offers/my': 'Looked at their route offer',
  'POST /route-offers': 'Offered free seats on their route',
  'DELETE /route-offers/:id': 'Withdrew a route offer',
  'POST /join-requests': 'Asked to join a shared ride',
  'GET /join-requests/my': 'Looked at their join requests',
  'POST /join-requests/:id/accept': 'Accepted a join request',
  'POST /join-requests/:id/decline': 'Declined a join request',
  'POST /rides/:id/invites': 'Invited a rider to share the ride',
  'POST /rides/:id/share-prompt': 'Asked their rider to share the ride',
  'GET /rides/:id/share-prompt': "Looked at the ride's share question",
  'POST /share-prompts/:id/accept': 'Agreed to share the ride',
  'POST /share-prompts/:id/decline': 'Said no to sharing the ride',

  // safety
  'POST /rides/:id/sos': 'Pressed SOS on the ride',
  'POST /sos': 'Pressed SOS',
  'GET /sos': 'Looked at the SOS alerts',

  // trust
  'POST /cases': 'Reported a problem',
  'GET /cases': 'Looked at the case queue',
  'GET /cases/my': 'Looked at the problems they reported',
  'GET /cases/:id': 'Looked at a case',
  'GET /cases/:id/logs': "Read a case's activity",
  'PATCH /cases/:id': 'Updated a case',
  'DELETE /cases/:id': 'Withdrew a case',
  'POST /cases/:id/evidence': 'Attached evidence to a case',
  'GET /cases/:id/evidence': "Looked at a case's evidence",
  'GET /cases/:id/evidence/:evidenceId/file': 'Opened a piece of evidence',
  'GET /cases/:id/evidence-pack': 'Exported a case as a PDF',
  'POST /strikes': 'Gave a strike',
  'GET /strikes': 'Looked at strikes',
  'GET /strikes/my': 'Looked at their own strikes',
  'GET /strikes/:id': 'Looked at a strike',
  'GET /users/me/suspensions': 'Looked at their own suspensions',
  'GET /users/:id/suspensions': "Looked at a user's suspensions",
  'PATCH /strikes/:id': "Changed a strike's reason",
  'DELETE /strikes/:id': 'Revoked a strike',
  'POST /strikes/:id/appeals': 'Appealed a strike',
  'GET /appeals': 'Looked at appeals',
  'PATCH /appeals/:id': 'Decided an appeal',

  // ledger
  'GET /drivers/me/earnings': 'Looked at their earnings and dues',
  'GET /riders/me/balance': 'Looked at their ride credit',
  'GET /ledger/accounts': 'Looked at the books',
  'GET /ledger/transfers': 'Looked at money movements',
  'GET /ledger/check': 'Checked that the books balance',
  'POST /drivers/me/dues/settle': 'Started paying their dues by bKash',
  // payments
  'GET /payments': 'Looked at all payments',
  'GET /payments/my': 'Looked at their payments',
  'GET /payments/reconciliations': 'Looked at the nightly payment checks',
  'POST /payments/reconciliations': 'Checked the payments of a day',
  'GET /payments/:id': 'Looked at a payment',
  'POST /payments/:id/confirm': 'Came back from the bKash checkout',
  'POST /payments/:id/refund': 'Refunded a payment',
  'POST /payments/refunds/:refundId/resolve': 'Recorded the result of an unclear refund',
  'POST /auth/otp': 'Asked for a phone code',
  'POST /auth/refresh': 'Renewed a login',
  'POST /auth/logout': 'Logged out',
  'POST /auth/password/reset': 'Reset a forgotten password',
  'GET /users/me/emergency-contact': 'Read the emergency contact',
  'PUT /users/me/emergency-contact': 'Saved an emergency contact',
  'DELETE /users/me/emergency-contact': 'Removed the emergency contact',
  'GET /payments/fake-checkout/:ref': 'Used the test checkout page',

  // audit
  'GET /audit-logs': 'Read the audit trail',
  'GET /audit-logs/:id': 'Read an audit entry',
  'GET /request-logs': 'Read the request log',

  // realtime
  'POST /realtime/ticket': 'Asked for a live-updates ticket',
  'GET /ops/live': 'Opened the live map',
  'GET /rides/:id/driver-location': 'Looked at the driver location',
};

const PREFIX = '/api/v1';

/** The plain-words action of a logged request: its route's entry, else the method and route. */
export function actionOf(method: string, route: string | null): string {
  if (route === null) {
    return 'Called an address that does not exist';
  }
  const path = route.startsWith(PREFIX) ? route.slice(PREFIX.length).replace(/\/$/, '') || '/' : route;
  const verb = method === 'HEAD' ? 'GET' : method;
  return REQUEST_ACTIONS[`${verb} ${path}`] ?? `${verb} ${path}`;
}
