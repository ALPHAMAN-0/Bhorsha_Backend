import { paisaToTk } from '../../common/money.js';

/** What a rider's receipt shows. Read from the database after the drop-off is saved. */
export interface TripReceipt {
  rideId: number;
  riderName: string;
  riderEmail: string | null;
  driverName: string | null;
  vehicleType: string;
  regNo: string | null;
  isShared: boolean;
  seats: number;
  distanceM: number;
  farePaisa: number | string;
  pickedUpAt: Date | null;
  droppedAt: Date;
}

export interface ReceiptEmail {
  subject: string;
  html: string;
}

const DHAKA_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Dhaka',
  dateStyle: 'medium',
  timeStyle: 'short',
});

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** The subject and HTML body of the receipt email for one drop-off. */
export function receiptEmail(receipt: TripReceipt): ReceiptEmail {
  const vehicle = receipt.regNo
    ? `${receipt.vehicleType}, ${receipt.regNo}`
    : receipt.vehicleType;
  const rows: [string, string][] = [
    ['Ride', `#${receipt.rideId} (${receipt.isShared ? 'shared' : 'solo'})`],
    ['Driver', receipt.driverName ?? '-'],
    ['Vehicle', vehicle],
    [
      'Picked up',
      receipt.pickedUpAt ? DHAKA_TIME.format(receipt.pickedUpAt) : '-',
    ],
    ['Dropped off', DHAKA_TIME.format(receipt.droppedAt)],
    ['Distance', `${(receipt.distanceM / 1000).toFixed(1)} km`],
    ['Seats', String(receipt.seats)],
  ];
  const table = rows
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 16px 4px 0;color:#555">${label}</td>` +
        `<td style="padding:4px 0">${safeText(value)}</td></tr>`,
    )
    .join('\r\n');

  return {
    subject: `Your Bhorsha receipt for ride #${receipt.rideId}`,
    html: [
      '<div style="font-family:Arial,sans-serif;max-width:480px">',
      `<h2 style="margin:0 0 8px">Thanks for riding with Bhorsha, ${safeText(receipt.riderName)}</h2>`,
      `<p style="font-size:22px;margin:0 0 16px"><b>Fare: Tk ${paisaToTk(receipt.farePaisa).toFixed(2)}</b></p>`,
      `<table style="border-collapse:collapse">${table}</table>`,
      '<p style="color:#777;font-size:12px">This fare was locked when you booked the ride. ' +
        'If something is wrong, open a support case in the Bhorsha app.</p>',
      '</div>',
    ].join('\r\n'),
  };
}

/**
 * Names come from users, so they are escaped before they go into HTML. Line
 * breaks become spaces, so a name can never end the SMTP message early.
 */
function safeText(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}
