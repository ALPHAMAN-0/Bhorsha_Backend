import { dhakaDate, dhakaHour } from './payment-reconciliation.service.js';

describe('Dhaka time for the nightly payment check', () => {
  it('reads the calendar day in Dhaka (UTC+6), not on the server', () => {
    expect(dhakaDate(Date.parse('2026-12-06T17:59:59Z'))).toBe('2026-12-06');
    expect(dhakaDate(Date.parse('2026-12-06T18:00:00Z'))).toBe('2026-12-07'); // midnight in Dhaka
  });

  it('reads the hour in Dhaka', () => {
    expect(dhakaHour(Date.parse('2026-12-06T19:59:00Z'))).toBe(1);
    expect(dhakaHour(Date.parse('2026-12-06T20:00:00Z'))).toBe(2); // 02:00: the check of the 6th can run
  });
});
