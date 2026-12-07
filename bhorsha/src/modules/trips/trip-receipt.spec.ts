import { receiptEmail, type TripReceipt } from './trip-receipt.js';

const receipt: TripReceipt = {
  rideId: 14,
  riderName: 'Rahim Uddin',
  riderEmail: 'rahim@example.com',
  driverName: 'Karim Mia',
  vehicleType: 'CNG',
  regNo: 'DHAKA METRO-THA 11-2233',
  isShared: false,
  seats: 1,
  distanceM: 4250,
  farePaisa: 15250,
  pickedUpAt: new Date('2026-12-05T06:00:00Z'),
  droppedAt: new Date('2026-12-05T06:25:00Z'),
};

describe('receiptEmail', () => {
  it('shows the fare, the ride and the trip details', () => {
    const { subject, html } = receiptEmail(receipt);

    expect(subject).toBe('Your Bhorsha receipt for ride #14');
    expect(html).toContain('Rahim Uddin');
    expect(html).toContain('Fare: Tk 152.50');
    expect(html).toContain('#14 (solo)');
    expect(html).toContain('Karim Mia');
    expect(html).toContain('CNG, DHAKA METRO-THA 11-2233');
    expect(html).toContain('4.3 km');
  });

  it('shows the times in Dhaka time', () => {
    const { html } = receiptEmail(receipt);

    expect(html).toContain('12:00'); // 06:00 UTC
    expect(html).toContain('12:25');
  });

  it('escapes names so they cannot add HTML', () => {
    const { html } = receiptEmail({
      ...receipt,
      riderName: '<script>alert(1)</script>',
    });

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('turns line breaks in a name into spaces', () => {
    const { html } = receiptEmail({
      ...receipt,
      riderName: 'Rahim\r\n.\r\nQUIT',
    });

    expect(html).toContain('Rahim . QUIT');
    expect(html).not.toMatch(/\n\./);
  });

  it('works without a driver, a vehicle number or a pickup time', () => {
    const { html } = receiptEmail({
      ...receipt,
      driverName: null,
      regNo: null,
      pickedUpAt: null,
      isShared: true,
      seats: 2,
    });

    expect(html).toContain('#14 (shared)');
    expect(html).toMatch(/Driver<\/td><td[^>]*>-</);
    expect(html).toMatch(/Vehicle<\/td><td[^>]*>CNG</);
  });
});
