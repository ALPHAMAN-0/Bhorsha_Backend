import { jamProtectionPaisa } from './jam-protection.js';

// A 20 minute prediction at Tk 1 a minute, and Tk 40 of commission (so the cap is Tk 20 = 2000 paisa).
const base = { predictedMinutes: 20, perMinPaisa: 100, commissionPaisa: 4000 };

describe('jamProtectionPaisa', () => {
  it.each([0, 10, 20, 29, 30])('pays nothing when the trip took %s min (up to 1.5 x 20)', (actualMinutes) => {
    expect(jamProtectionPaisa({ ...base, actualMinutes })).toBe(0);
  });

  it('pays per_min x the minutes beyond 1.5 x the prediction', () => {
    expect(jamProtectionPaisa({ ...base, actualMinutes: 40 })).toBe(1000); // 10 min x 100
    expect(jamProtectionPaisa({ ...base, actualMinutes: 30.5 })).toBe(50);
  });

  it('caps the payment at 50% of the commission', () => {
    expect(jamProtectionPaisa({ ...base, actualMinutes: 200 })).toBe(2000);
    expect(jamProtectionPaisa({ ...base, actualMinutes: 50 })).toBe(2000); // exactly the cap
  });

  it('rounds the cap down to whole paisa', () => {
    expect(jamProtectionPaisa({ ...base, commissionPaisa: 4001, actualMinutes: 500 })).toBe(2000);
  });

  it('pays nothing when there is no commission', () => {
    expect(jamProtectionPaisa({ ...base, commissionPaisa: 0, actualMinutes: 500 })).toBe(0);
  });

  it('pays nothing for a seat with no prediction or per-minute rate in its snapshot (booked before S11)', () => {
    expect(jamProtectionPaisa({ ...base, predictedMinutes: undefined, actualMinutes: 500 })).toBe(0);
    expect(jamProtectionPaisa({ ...base, perMinPaisa: undefined, actualMinutes: 500 })).toBe(0);
    expect(jamProtectionPaisa({ ...base, perMinPaisa: 0, actualMinutes: 500 })).toBe(0);
    expect(jamProtectionPaisa({ ...base, predictedMinutes: '20', actualMinutes: 500 })).toBe(0);
    expect(jamProtectionPaisa({ ...base, predictedMinutes: 0, actualMinutes: 500 })).toBe(0);
  });

  it('pays nothing for a bad trip time', () => {
    expect(jamProtectionPaisa({ ...base, actualMinutes: Number.NaN })).toBe(0);
    expect(jamProtectionPaisa({ ...base, actualMinutes: -5 })).toBe(0);
  });
});
