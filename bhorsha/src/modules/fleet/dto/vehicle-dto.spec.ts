import { REG_NO_PATTERN } from './create-vehicle.dto.js';

describe('REG_NO_PATTERN', () => {
  it.each(['DHAKA METRO-GA 11-2345', 'DHAKA METRO-THA 11-2233', 'CHATTOGRAM-HA 55-5502', 'SYLHET-A 01-0001'])(
    'takes %s',
    (plate) => {
      expect(REG_NO_PATTERN.test(plate)).toBe(true);
    },
  );

  it.each([
    'DHAKA  METRO-GA 11-2345', // two spaces: the same plate again, past the unique index
    'DHAKA METRO -GA 11-2345',
    ' DHAKA METRO-GA 11-2345',
    'DHAKA METRO- GA 11-2345',
    ' -GA 11-2345',
    'dhaka metro-ga 11-2345',
    'DHAKA METRO-GA 11-234',
    'abc',
  ])('refuses %j', (plate) => {
    expect(REG_NO_PATTERN.test(plate)).toBe(false);
  });
});
