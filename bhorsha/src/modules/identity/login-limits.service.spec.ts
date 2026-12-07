import { HttpException } from '@nestjs/common';
import { LoginLimitsService, minutesText, tooManyRequests } from './login-limits.service.js';

const PHONE = '+8801712345678';
const calm = { phoneTries: 1, phoneFreeIn: 900, networkTries: 1, networkFreeIn: 900 };

/** The try is written first (id 41), then the counts are read; a refused try is deleted. */
function setup(counts: Record<string, unknown> = calm, settings: Record<string, string> = {}) {
  const dataSource = {
    query: vi.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.startsWith('INSERT INTO login_failures')) {
        return [{ id: 41 }];
      }
      if (sql.includes('count(*)')) {
        return [counts];
      }
      return [[], 0];
    }),
  };
  const config = { get: vi.fn((key: string) => settings[key]) };
  const statements = () => dataSource.query.mock.calls.map(([sql, params]) => ({ sql: String(sql), params }));
  return { service: new LoginLimitsService(dataSource as never, config as never), dataSource, statements };
}

async function refused(work: Promise<unknown>): Promise<HttpException> {
  const error = await work.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpException);
  expect((error as HttpException).getStatus()).toBe(429);
  return error as HttpException;
}

describe('LoginLimitsService.begin', () => {
  it('writes the try down before anything is checked, then counts it with the others', async () => {
    const { service, statements } = setup({ ...calm, phoneTries: 5, networkTries: 30 });

    await expect(service.begin(PHONE, '::ffff:10.0.0.1')).resolves.toBe(41);

    const run = statements();
    expect(run[0]).toEqual({ sql: 'INSERT INTO login_failures (phone, ip) VALUES ($1, $2) RETURNING id', params: [PHONE, '10.0.0.1'] });
    expect(run[1].sql).toContain('count(*) FILTER (WHERE phone = $1)');
    expect(run[1].params).toEqual([PHONE, '10.0.0.1']);
    expect(run).toHaveLength(2);
  });

  it('counts IPv6 clients by their /64', async () => {
    const { service, statements } = setup();
    await service.begin(PHONE, '2001:db8:aa:bb:1:2:3:4');
    expect(statements()[0].params).toEqual([PHONE, '2001:db8:aa:bb::/64']);
  });

  it('refuses the 6th try in 15 minutes for a phone, and takes the refused try back', async () => {
    const { service, statements } = setup({ ...calm, phoneTries: 6, phoneFreeIn: 500.4 });

    const error = await refused(service.begin(PHONE, '10.0.0.1'));

    expect(error.message).toBe('Too many wrong passwords for this phone: try again in 9 minutes, or reset your password');
    expect(error.getResponse()).toMatchObject({ details: { retryAfterSeconds: 501 } });
    expect(statements()[2]).toEqual({ sql: 'DELETE FROM login_failures WHERE id = $1', params: [41] });
  });

  it('refuses a network over its limit, and skips that check without an address', async () => {
    const strict = setup({ ...calm, networkTries: 11, networkFreeIn: 30 }, { LOGIN_FAILURES_PER_IP: '10' });
    const error = await refused(strict.service.begin(PHONE, '10.0.0.1'));
    expect(error.message).toBe('Too many failed logins from this network: try again in 1 minute');

    const noAddress = setup({ ...calm, networkTries: 11 }, { LOGIN_FAILURES_PER_IP: '10' });
    await expect(noAddress.service.begin(PHONE, null)).resolves.toBe(41);
    expect(noAddress.statements()[0].params).toEqual([PHONE, null]);
  });

  it('reads its limits from the settings, and an empty setting means the default', async () => {
    await refused(setup({ ...calm, phoneTries: 4 }, { LOGIN_FAILURES_PER_PHONE: '3' }).service.begin(PHONE, null));
    await expect(setup({ ...calm, phoneTries: 5 }, { LOGIN_FAILURES_PER_PHONE: '' }).service.begin(PHONE, null)).resolves.toBe(41);
  });
});

describe('LoginLimitsService bookkeeping', () => {
  it('takes a try back, clears a phone after a right password and prunes old rows', async () => {
    const { service, statements } = setup();
    await service.release(41);
    await service.clear(PHONE);
    await service.prune();
    expect(statements().map((s) => s.sql)).toEqual([
      'DELETE FROM login_failures WHERE id = $1',
      'DELETE FROM login_failures WHERE phone = $1',
      `DELETE FROM login_failures WHERE created_at < now() - interval '1 day'`,
      `DELETE FROM otp_codes WHERE created_at < now() - interval '7 days'`,
    ]);
  });
});

describe('tooManyRequests and minutesText', () => {
  it('rounds waits up, to at least a second and a minute', () => {
    expect(tooManyRequests('Wait', 0.2).getResponse()).toEqual({
      code: 'TOO_MANY_REQUESTS',
      message: 'Wait',
      details: { retryAfterSeconds: 1 },
    });
    expect(minutesText(10)).toBe('1 minute');
    expect(minutesText(60)).toBe('1 minute');
    expect(minutesText(61)).toBe('2 minutes');
  });
});
