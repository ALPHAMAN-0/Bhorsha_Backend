import { ForbiddenException } from '@nestjs/common';
import { assertNotSuspended, suspendedUntilOf } from './suspension.js';

const NOW = new Date('2026-12-07T10:00:00Z');

describe('assertNotSuspended', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refuses a suspended user and names the end in Dhaka time', () => {
    const until = new Date('2026-12-10T10:00:00Z');
    expect(() => assertNotSuspended({ suspendedUntil: until })).toThrow(ForbiddenException);
    expect(() => assertNotSuspended({ suspendedUntil: until })).toThrow('Your account is suspended until 10 December 2026 at 16:00');
  });

  it('names another party when asked, so the message is not about "your" account', () => {
    const until = new Date('2026-12-10T10:00:00Z');
    expect(() => assertNotSuspended({ suspendedUntil: until }, "The driver's account")).toThrow(
      "The driver's account is suspended until 10 December 2026 at 16:00",
    );
  });

  it('takes a date sent as text', () => {
    expect(() => assertNotSuspended({ suspendedUntil: '2026-12-10T10:00:00Z' })).toThrow(ForbiddenException);
  });

  it.each([null, undefined, new Date('2026-12-07T09:59:59Z'), new Date(NOW)])('lets %s through', (until) => {
    expect(() => assertNotSuspended({ suspendedUntil: until })).not.toThrow();
    expect(suspendedUntilOf({ suspendedUntil: until })).toBeNull();
  });

  it('lets a missing user object through (a profile without its user loaded)', () => {
    expect(() => assertNotSuspended(undefined)).not.toThrow();
    expect(() => assertNotSuspended(null)).not.toThrow();
  });
});
