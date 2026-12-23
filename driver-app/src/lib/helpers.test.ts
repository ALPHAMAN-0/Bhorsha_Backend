import { describe, expect, it } from 'vitest';
import { createServerClock, formatWait, secondsUntil } from './clock';
import { createKeyring } from './keyring';
import { loadKept, saveKept } from './kept';
import { fieldMessages, plainWords } from './messages';
import { toBdPhone } from './phone';
import { memoryStore } from './testing';

describe('toBdPhone', () => {
  it.each([
    '01911000005',
    '+8801911000005',
    '8801911000005',
    '1911000005',
    ' 01911-000 005 ',
  ])('reads %s', (typed) => {
    expect(toBdPhone(typed)).toBe('+8801911000005');
  });

  it('leaves anything else for the API to refuse', () => {
    expect(toBdPhone(' 0123 ')).toBe('0123');
    expect(toBdPhone('+14155550123')).toBe('+14155550123');
  });
});

describe('plainWords', () => {
  it('drops API routes from a message', () => {
    expect(
      plainWords(
        'You owe Tk 520, above the limit of Tk 500: settle your dues (POST /drivers/me/dues/settle) to go online',
      ),
    ).toBe(
      'You owe Tk 520, above the limit of Tk 500: settle your dues to go online',
    );
  });

  it('shows a server time as a date and time', () => {
    const text = plainWords(
      'Your account is suspended until 2026-12-30T10:00:00.000Z',
    );
    expect(text).toMatch(
      /^Your account is suspended until \d+ (Dec|Jan),? \d+:00 [ap]m$/i,
    );
  });

  it('explains why a location was refused', () => {
    expect(plainWords('GPS accuracy of 120.4 m is worse than 50 m')).toBe(
      'Your GPS is off by 120 m. Move to open sky.',
    );
    expect(
      plainWords('Impossible speed: 1800 km/h from the last location'),
    ).toBe('Your location jumped too far. It will be sent again in a minute.');
  });

  it('leaves a clear message alone', () => {
    expect(plainWords('Wrong PIN')).toBe('Wrong PIN');
  });
});

describe('fieldMessages', () => {
  it('gives one reason for each field, with its everyday name', () => {
    expect(
      fieldMessages([
        { field: 'otp', messages: ['otp must be the 6-digit code', 'other'] },
        { field: 'unknown', messages: ['unknown should not exist'] },
      ]),
    ).toBe('Code must be the 6-digit code. unknown should not exist.');
  });

  it('is null when there is nothing to say', () => {
    expect(fieldMessages(null)).toBeNull();
    expect(fieldMessages([{ field: 'x' }])).toBeNull();
  });
});

describe('createServerClock', () => {
  it('counts to a server time correctly on a phone whose clock is 5 minutes ahead', () => {
    const server = Date.parse('2026-12-23T10:00:00Z');
    const clock = createServerClock(() => server + 5 * 60_000);
    const endsAt = '2026-12-23T10:00:12Z';
    expect(secondsUntil(endsAt, clock.now())).toBe(0); // what the phone alone would show

    clock.sync('2026-12-23T10:00:00Z');

    expect(secondsUntil(endsAt, clock.now())).toBe(12);
  });

  it('ignores a missing time', () => {
    const clock = createServerClock(() => 1000);
    clock.sync(null);
    clock.sync('nonsense');
    expect(clock.now()).toBe(1000);
  });
});

describe('formatWait', () => {
  it('shows m:ss', () => {
    expect([300, 65, 9].map(formatWait)).toEqual(['5:00', '1:05', '0:09']);
  });
});

describe('createKeyring', () => {
  it('gives an action one key until it is answered', () => {
    const keys = createKeyring();
    const first = keys.keyFor('accept');
    expect(keys.keyFor('accept')).toBe(first);
    expect(keys.keyFor('other')).not.toBe(first);

    keys.answered('accept');
    expect(keys.keyFor('accept')).not.toBe(first);
  });

  it('forgets a key the driver gave up on', () => {
    let now = 0;
    const keys = createKeyring(() => now);
    const first = keys.keyFor('accept');
    now = 3 * 60_000;
    expect(keys.keyFor('accept')).not.toBe(first);
  });
});

describe('kept values', () => {
  it('are kept per driver, and forgotten with null', () => {
    const store = memoryStore();
    saveKept('offer', 5, { id: 1 }, store);

    expect(loadKept('offer', 5, store)).toEqual({ id: 1 });
    expect(loadKept('offer', 6, store)).toBeNull();

    saveKept('offer', 5, null, store);
    expect(loadKept('offer', 5, store)).toBeNull();
  });

  it('ignores broken data', () => {
    const store = memoryStore();
    store.items.set('bhorsha.driver.offer.5', '{');
    expect(loadKept('offer', 5, store)).toBeNull();
  });
});
