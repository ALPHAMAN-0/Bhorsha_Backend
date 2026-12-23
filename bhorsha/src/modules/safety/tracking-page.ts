import { createHash } from 'node:crypto';
import type { TrackingView } from './safety.service.js';
import { EMERGENCY_CALL, TRACKING_HOURS } from './sos-tracking.js';

/**
 * The live-tracking link of an SOS as a page a person can read (R15). The emergency contact opens it
 * from a text message, maybe on an old phone and a slow network, so everything is in this one
 * answer. Nothing is loaded from elsewhere: no map service learns where the person is until the
 * contact opens the map.
 */

const STYLE = `
*{box-sizing:border-box}
body{margin:0;background:#f8fafc;color:#0f172a;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main,#stale{max-width:32rem;margin:0 auto;padding:24px 16px}
h1{margin:0;font-size:1.5rem;line-height:1.25;overflow-wrap:anywhere}
h2{margin:0;font-size:1rem}
p{margin:4px 0 0}
section{margin-top:16px;padding:16px;background:#fff;border:1px solid #e2e8f0;border-radius:12px}
a{display:block;margin-top:12px;padding:12px 16px;border-radius:8px;color:#fff;background:#115e59;font-weight:600;text-align:center;text-decoration:none}
a:focus-visible{outline:3px solid #0f172a;outline-offset:2px}
.call{background:#b91c1c}
.small{color:#475569;font-size:.875rem}
dl{display:grid;grid-template-columns:auto 1fr;gap:4px 16px;margin:0}
dt{color:#475569}
dd{margin:0;font-weight:600;overflow-wrap:anywhere}
#stale{padding:12px 16px;background:#fef3c7}
#stale[hidden]{display:none}`;

/**
 * Reads the page again and swaps its content. When that fails (no network, the API restarts), the
 * last position stays on the screen; a plain page refresh would lose it.
 */
const SCRIPT = `
let timer, ended = false;
const stale = document.getElementById('stale');
function later() { clearTimeout(timer); timer = setTimeout(update, 15000); }
async function update() {
  try {
    const answer = await fetch(location.href, { headers: { Accept: 'text/html' }, cache: 'no-store' });
    ended = answer.status === 404 || answer.status === 410;
    if (!answer.ok && !ended) throw new Error(String(answer.status));
    const page = new DOMParser().parseFromString(await answer.text(), 'text/html');
    const now = document.querySelector('main'), next = page.querySelector('main');
    if (now.innerHTML !== next.innerHTML) now.replaceWith(next);
    document.title = page.title;
    stale.hidden = true;
  } catch { stale.hidden = false; }
  if (!ended) later();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !ended) update(); });
later();`;

const hash = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

/** The page's own style and script and nothing else, and no other site may show it in a frame. */
export const PAGE_CSP =
  `default-src 'none'; style-src ${hash(STYLE)}; script-src ${hash(SCRIPT)}; connect-src 'self'; ` +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const DHAKA = { timeZone: 'Asia/Dhaka', hour: 'numeric', minute: '2-digit', hour12: true } as const;
const DAY_AND_TIME = new Intl.DateTimeFormat('en-GB', { ...DHAKA, day: 'numeric', month: 'short' });
const TIME = new Intl.DateTimeFormat('en-GB', DHAKA);
const EXACT_TIME = new Intl.DateTimeFormat('en-GB', { ...DHAKA, second: '2-digit' });

const VEHICLES: Record<string, string> = { CAR: 'car', BIKE: 'bike', CNG: 'CNG' };
/** The ride is looking for a driver: the one on the page is the one it had when the SOS was sent. */
const SEARCHING = ['REQUESTED', 'OFFERING'];

type Ride = NonNullable<TrackingView['ride']>;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const vehicleOf = (ride: Ride | null) => VEHICLES[ride?.vehicle_type ?? ''] ?? 'vehicle';

const callButton = `<a class="call" href="${EMERGENCY_CALL.call}">Call ${EMERGENCY_CALL.number}</a>`;

const place = (title: string, note: string, what: string, point: { lat: number; lng: number }) =>
  `<section><h2>${title}</h2><p>${note}</p>` +
  `<a href="https://www.google.com/maps/search/?api=1&amp;query=${point.lat},${point.lng}" target="_blank" rel="noreferrer">Show the ${what} on a map</a></section>`;

/** Where the person stands in the ride: should the contact look for the car, or go to the place of the SOS? */
function whereabouts(name: string, ride: Ride | null): string {
  if (!ride) return 'It was not sent from a ride, so there is no vehicle to follow.';
  const vehicle = vehicleOf(ride);
  switch (ride.person) {
    case 'DRIVING':
      return `${name} is the driver.`;
    case 'ON_BOARD':
      return ride.status === 'AWAITING_HANDOVER'
        ? `The ${vehicle} ${name} is riding in has stopped, and another driver is being asked to come.`
        : `${name} was picked up and is on the trip.`;
    case 'WAITING':
      return (
        `${name} has not been picked up yet. ` +
        (SEARCHING.includes(ride.status)
          ? 'No driver is on the way right now.'
          : `The ${vehicle} is ${ride.status === 'ARRIVED' ? 'at the pickup' : 'on its way'}.`)
      );
    case 'LEFT':
      return `${name} is no longer on this ride.`;
  }
}

function rideFacts(ride: Ride): string {
  const then = SEARCHING.includes(ride.status) ? ' then' : '';
  const vehicle = vehicleOf(ride);
  const facts: [string, string | null][] = [
    [`Vehicle${then}`, ride.vehicle_reg_no && `${vehicle[0].toUpperCase()}${vehicle.slice(1)}, ${ride.vehicle_reg_no}`],
    [`Driver${then}`, ride.driver_first_name],
    ['Ride number', String(ride.id)],
  ];
  const rows = facts.filter(([, value]) => value).map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value!)}</dd>`);
  return `<section><dl>${rows.join('')}</dl></section>`;
}

const page = (title: string, content: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
<noscript><meta http-equiv="refresh" content="30"></noscript>
</head>
<body>
<p id="stale" role="status" hidden>No connection. This is the last thing we heard. The page keeps trying.</p>
<main>${content}</main>
<script>${SCRIPT}</script>
</body>
</html>
`;

export function trackingPage(view: TrackingView): string {
  const name = escapeHtml(view.person_first_name);
  const { ride, position, sos_position: sentFrom } = view;
  const vehicle = vehicleOf(ride);
  const places = [
    position?.source === 'DRIVER_LIVE' &&
      place(`Where the ${vehicle} is now`, `Seen at ${EXACT_TIME.format(position.at)}.`, vehicle, position),
    sentFrom && place('Where the SOS was sent', `At ${TIME.format(view.sos_at)}.`, 'place', sentFrom),
  ].filter(Boolean);
  return page(
    `SOS from ${name}`,
    `<h1>${name} sent an SOS</h1><p>${DAY_AND_TIME.format(view.sos_at)}. ${whereabouts(name, ride)}</p>` +
      `<section><p>Call ${name} first. If you think they are in danger, call 999: Bhorsha has not called it for them.</p>${callButton}</section>` +
      (places.join('') || `<section><h2>No position</h2><p>The phone did not send one.</p></section>`) +
      (ride ? rideFacts(ride) : '') +
      `<p class="small">This page updates by itself. The link works until ${TIME.format(view.expires_at)}, Dhaka time.</p>`,
  );
}

/** What the page says instead when there is nothing to show, by the status of the answer. */
export function trackingProblemPage(status: number): string {
  const [title, text] =
    status === 410
      ? ['This link has ended', `It shows where somebody is for ${TRACKING_HOURS} hours after their SOS. Call them to make sure they are safe.`]
      : status === 404
        ? ['We do not know this link', 'Check that you opened the whole link from the message.']
        : ['We cannot show the position right now', 'The page tries again by itself in a moment.'];
  return page(title, `<h1>${title}</h1><p>${text}</p><section><p>If somebody is in danger, call 999.</p>${callButton}</section>`);
}
