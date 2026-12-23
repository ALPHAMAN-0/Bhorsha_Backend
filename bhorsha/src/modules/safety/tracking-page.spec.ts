import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import type { TrackingView } from './safety.service.js';
import { PAGE_CSP, trackingPage, trackingProblemPage } from './tracking-page.js';
import { EMERGENCY_CALL } from './sos-tracking.js';

const ride: NonNullable<TrackingView['ride']> = {
  id: 42, status: 'IN_PROGRESS', person: 'ON_BOARD', vehicle_type: 'CAR',
  vehicle_reg_no: 'DHAKA METRO-GA 11-2345', driver_first_name: 'Karim',
};
const view: TrackingView = {
  status: 'LIVE',
  person_first_name: 'Nusrat',
  sos_at: new Date('2026-12-23T19:28:00Z'),
  expires_at: new Date('2026-12-23T21:28:00Z'),
  position: { lat: 23.9, lng: 90.5, at: new Date('2026-12-23T19:31:05Z'), source: 'DRIVER_LIVE' },
  sos_position: { lat: 23.81, lng: 90.41 },
  ride,
  emergency: EMERGENCY_CALL,
};
/** What a person reads: the text of <main>. */
const read = (html: string) => html.slice(html.indexOf('<main>'), html.indexOf('</main>')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const withRide = (change: Partial<typeof ride>, rest: Partial<TrackingView> = {}) => read(trackingPage({ ...view, ...rest, ride: { ...ride, ...change } }));

describe('the page behind the tracking link of an SOS (R15)', () => {
  it('says who, when, where the car is now, where the SOS was sent, and how to call 999', () => {
    const html = trackingPage(view);
    const text = read(html);
    expect(html).toContain('<title>SOS from Nusrat</title>');
    expect(text).toContain('Nusrat sent an SOS 24 Dec, 1:28 am. Nusrat was picked up and is on the trip.');
    expect(text).toContain('Where the car is now Seen at 1:31:05 am. Show the car on a map');
    expect(text).toContain('Where the SOS was sent At 1:28 am. Show the place on a map');
    expect(text).toContain('Vehicle Car, DHAKA METRO-GA 11-2345 Driver Karim Ride number 42');
    expect(text).toContain('Bhorsha has not called it for them');
    expect(text).toContain('The link works until 3:28 am, Dhaka time.');
    expect(html).toContain('href="tel:999"');
    expect(html).toContain('query=23.9,90.5"');
    expect(html).toContain('query=23.81,90.41"');
  });

  it.each([
    [{ person: 'WAITING', status: 'ACCEPTED' }, 'Nusrat has not been picked up yet. The car is on its way.'],
    [{ person: 'WAITING', status: 'ARRIVED', vehicle_type: 'CNG' }, 'Nusrat has not been picked up yet. The CNG is at the pickup.'],
    [{ person: 'ON_BOARD', status: 'AWAITING_HANDOVER', vehicle_type: 'BIKE' }, 'The bike Nusrat is riding in has stopped'],
    [{ person: 'DRIVING' }, 'Nusrat is the driver.'],
    [{ person: 'LEFT', status: 'COMPLETED' }, 'Nusrat is no longer on this ride.'],
  ] as const)('tells the contact where to look: %j', (change, sentence) => {
    expect(withRide(change)).toContain(sentence);
  });

  it('after the driver cancelled, names the car and the driver of the moment of the SOS', () => {
    const text = withRide({ person: 'WAITING', status: 'REQUESTED' }, { position: { ...view.sos_position!, at: view.sos_at, source: 'SOS' } });
    expect(text).toContain('No driver is on the way right now.');
    expect(text).toContain('Vehicle then Car, DHAKA METRO-GA 11-2345 Driver then Karim');
    expect(text).not.toContain('is now');
    expect(text.match(/Where the SOS was sent/g)).toHaveLength(1);
  });

  it('works without a ride and without a position', () => {
    const text = read(trackingPage({ ...view, ride: null, position: null, sos_position: null }));
    expect(text).toContain('It was not sent from a ride');
    expect(text).toContain('No position The phone did not send one.');
    expect(text).not.toContain('Vehicle');
  });

  it('shows a name as text, never as HTML', () => {
    const html = trackingPage({ ...view, person_first_name: '<img/src=x>', ride: { ...ride, driver_first_name: '"><script>x' } });
    expect(html).not.toContain('<img');
    expect(html.match(/<script>/g)).toHaveLength(1);
  });

  it('allows its own script and style only, and the script is valid', () => {
    const html = trackingPage(view);
    const inside = (tag: string) => html.slice(html.indexOf(`<${tag}>`) + tag.length + 2, html.indexOf(`</${tag}>`));
    for (const tag of ['script', 'style']) {
      expect(PAGE_CSP).toContain(`${tag}-src 'sha256-${createHash('sha256').update(inside(tag)).digest('base64')}'`);
    }
    expect(() => new Script(inside('script'))).not.toThrow();
    expect(html).not.toMatch(/<(link|img|iframe)|src=/);
  });

  it.each([
    [404, 'We do not know this link'],
    [410, 'This link has ended'],
    [429, 'We cannot show the position right now'],
    [500, 'We cannot show the position right now'],
  ])('explains a %i, still with 999', (status, title) => {
    const html = trackingProblemPage(status);
    expect(read(html)).toContain(title);
    expect(html).toContain('href="tel:999"');
  });
});
