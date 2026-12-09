import { BadRequestException } from '@nestjs/common';
import { fromFilter, futureDate, limitOf, optionalId, positiveId, toFilterEnd } from './input.js';

describe('positiveId', () => {
  it('takes a whole number from JSON or a string of digits from a query', () => {
    expect(positiveId(7)).toBe(7);
    expect(positiveId('42', 'userId')).toBe(42);
  });

  it.each([
    ['zero', 0],
    ['a negative number', -3],
    ['a fraction', 2.5],
    ['true', true],
    ['an array', [7]],
    ['an exponent', '1e3'],
    ['hex', '0x1F'],
    ['spaces', ' 7 '],
    ['a sign', '+7'],
    ['an empty string', ''],
    ['null', null],
    ['an object', { id: 7 }],
    ['a number above 2^53', '9007199254740993'],
  ])('refuses %s', (_name, value) => {
    expect(() => positiveId(value, 'assignedTo')).toThrow(
      new BadRequestException('assignedTo must be a positive integer'),
    );
  });

  it('applies to optional ids and limits too', () => {
    expect(optionalId(undefined, 'rideId')).toBeNull();
    expect(() => optionalId(true, 'rideId')).toThrow(BadRequestException);
    expect(limitOf('10')).toBe(10);
    expect(() => limitOf('1e1')).toThrow(BadRequestException);
  });
});

describe('fromFilter and toFilterEnd', () => {
  it('keeps the whole day of a date-only to, and the day from its start', () => {
    expect(fromFilter('2026-12-01')).toEqual(new Date('2026-12-01T00:00:00Z'));
    // Compared with "<": every moment of the 1st is kept.
    expect(toFilterEnd('2026-12-01')).toEqual(new Date('2026-12-02T00:00:00Z'));
  });

  it('keeps a date-time as given, to its millisecond', () => {
    expect(fromFilter('2026-12-01T10:30:00+06:00')).toEqual(new Date('2026-12-01T04:30:00Z'));
    expect(toFilterEnd('2026-12-01T04:30:00.250Z')).toEqual(new Date('2026-12-01T04:30:00.251Z'));
  });

  it.each(['2026-02-31', '2026-13-01', '2026-02-30T10:00:00Z', 'yesterday', '5', '01/12/2026', '2026-12-01 10:00', ''])(
    'refuses %j instead of reading it as another day',
    (value) => {
      expect(() => fromFilter(value)).toThrow(new BadRequestException('from must be an ISO date or date-time'));
      expect(() => toFilterEnd(value)).toThrow(new BadRequestException('to must be an ISO date or date-time'));
    },
  );

  it('refuses a filter given twice (an array)', () => {
    expect(() => fromFilter(['2026-12-01', '2026-12-02'])).toThrow(BadRequestException);
  });
});

describe('futureDate', () => {
  it('takes a future ISO date and refuses a past or impossible one', () => {
    const next = new Date(Date.now() + 86_400_000).toISOString();
    expect(futureDate(next)).toEqual(new Date(next));
    expect(() => futureDate('2020-01-01')).toThrow('expiresAt must be a future ISO date');
    expect(() => futureDate('2099-02-31')).toThrow('expiresAt must be a future ISO date');
    expect(() => futureDate(undefined)).toThrow('expiresAt must be a future ISO date');
  });
});
