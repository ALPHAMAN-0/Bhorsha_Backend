import { type OfferRow, roundToArea, toOfferView } from './offer-view.js';

const row: OfferRow = {
  offerId: 7,
  rideId: 41,
  driverId: 3,
  round: 1,
  sequence: 2,
  mode: 'SEQUENTIAL',
  priority: false,
  expiresAt: '2026-12-08T10:00:12.000Z',
  secondsLeft: '11.2',
  pickupDistanceM: 1234,
  etaSeconds: 222,
  vehicleType: 'CAR',
  isShared: false,
  seatsFree: 0,
  dropLat: '23.791567',
  dropLng: '90.415049',
  tripDistanceM: 6500,
  farePaisa: '18550',
  predictedMinutes: '17',
};

describe('toOfferView (FR-MA-2)', () => {
  it('shows the fare, the trip, the pickup ETA and when the offer ends', () => {
    expect(toOfferView(row)).toEqual({
      offerId: 7,
      rideId: 41,
      round: 1,
      sequence: 2,
      mode: 'SEQUENTIAL',
      priority: false,
      expiresAt: '2026-12-08T10:00:12.000Z',
      expiresInSeconds: 12,
      vehicleType: 'CAR',
      isShared: false,
      seatsFree: 0,
      destinationArea: { lat: 23.79, lng: 90.42, approximate: true },
      tripDistanceKm: 6.5,
      predictedMinutes: 17,
      fareTk: 185.5,
      pickupDistanceKm: 1.23,
      pickupEtaSeconds: 222,
    });
  });

  it('never carries the exact drop-off, the pickup or any address', () => {
    const text = JSON.stringify(toOfferView({ ...row, dropLat: 23.791567, dropLng: 90.415049 }));
    expect(text).not.toContain('23.791567');
    expect(text).not.toContain('90.415049');
    expect(Object.keys(toOfferView(row))).not.toEqual(expect.arrayContaining(['pickup', 'drop', 'destination', 'origin', 'dropLat']));
  });

  it('has no predicted time for a booking made before predictions', () => {
    expect(toOfferView({ ...row, predictedMinutes: null }).predictedMinutes).toBeNull();
    expect(toOfferView({ ...row, predictedMinutes: 'soon' }).predictedMinutes).toBeNull();
  });

  it('never shows negative seconds left', () => {
    expect(toOfferView({ ...row, secondsLeft: -3 }).expiresInSeconds).toBe(0);
  });
});

describe('roundToArea', () => {
  it('rounds to 2 decimals of a degree (about 1 km)', () => {
    expect(roundToArea('23.7449')).toBe(23.74);
    expect(roundToArea(90.4151)).toBe(90.42);
    expect(roundToArea(-0.004)).toBe(-0);
  });

  it('puts two places within 100 m of each other in the same or a neighbouring area, never closer than the grid', () => {
    expect(roundToArea(23.7801)).toBe(roundToArea(23.7804));
  });
});
