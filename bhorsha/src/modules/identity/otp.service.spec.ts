import { BadRequestException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import { OTP_MAX_TRIES, OtpPurpose, OtpService } from './otp.service.js';

const PHONE = '+8801712345678';
const quiet = { phoneSends: 1, lastAgo: null, phoneFreeIn: 3600, networkSends: 1, networkFreeIn: 3600 };

interface Setup {
  counts?: Record<string, unknown>;
  tried?: Record<string, unknown>[];
  latest?: Record<string, unknown>[];
  settings?: Record<string, string>;
}

/** A send is written first (id 9), then counted; a check tries the newest code. */
function setup({ counts = quiet, tried = [], latest = [], settings = {} }: Setup = {}) {
  const dataSource = {
    query: vi.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.startsWith('INSERT INTO otp_codes')) {
        return [{ id: 9 }];
      }
      if (sql.includes('count(*)')) {
        return [counts];
      }
      if (sql.startsWith('UPDATE otp_codes SET attempts')) {
        return [tried, tried.length];
      }
      if (sql.startsWith('SELECT used_at IS NOT NULL')) {
        return latest;
      }
      return [[], 1];
    }),
  };
  const sms = { name: 'test', send: vi.fn() };
  const env: Record<string, string> = { JWT_ACCESS_SECRET: 'unit-test-access-secret', ...settings };
  const config = { get: vi.fn((key: string) => env[key]), getOrThrow: vi.fn((key: string) => env[key]) };
  const service = new OtpService(dataSource as never, sms as never, config as never);
  const statements = () => dataSource.query.mock.calls.map(([sql, params]) => ({ sql: String(sql), params }));
  return { service, dataSource, sms, statements };
}

type Ctx = ReturnType<typeof setup>;

/** Sends a code; returns it and the hash that was stored for it. */
async function sendCode(ctx: Ctx, purpose = OtpPurpose.SIGN_UP): Promise<{ code: string; hash: string }> {
  await ctx.service.send(PHONE, purpose, '10.0.0.1');
  const text = ctx.sms.send.mock.calls.at(-1)![1] as string;
  const insert = ctx.statements().find((s) => s.sql.startsWith('INSERT INTO otp_codes'))!;
  return { code: /\b(\d{6})\b/.exec(text)![1], hash: (insert.params as string[])[2] };
}

async function caught(work: Promise<unknown>): Promise<HttpException> {
  const error = await work.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpException);
  return error as HttpException;
}

describe('OtpService.send', () => {
  it('writes the send down first, counts it, then texts a 6-digit code stored only as an HMAC', async () => {
    const ctx = setup();
    const { code, hash } = await sendCode(ctx);

    expect(code).toMatch(/^\d{6}$/);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(code);
    const run = ctx.statements();
    expect(run[0].sql).toContain('INSERT INTO otp_codes');
    expect(run[0].params).toEqual([PHONE, OtpPurpose.SIGN_UP, hash, '10.0.0.1', 5]);
    expect(run[1].sql).toContain('FILTER (WHERE phone = $1 AND id <> $3)');
    expect(run[1].params).toEqual([PHONE, '10.0.0.1', 9]);
    expect(run).toHaveLength(2);
    expect(ctx.sms.send).toHaveBeenCalledWith(PHONE, expect.stringContaining('sign-up code'));
  });

  it('answers the same whatever it texts: a code, an account note, or nothing', async () => {
    const answers = [];
    for (const delivery of ['CODE', 'ACCOUNT_EXISTS', 'NONE'] as const) {
      const ctx = setup();
      answers.push(await ctx.service.send(PHONE, OtpPurpose.SIGN_UP, null, delivery));
      const texts = ctx.sms.send.mock.calls.map(([, text]) => String(text));
      if (delivery === 'CODE') {
        expect(texts[0]).toMatch(/\b\d{6}\b/);
      } else if (delivery === 'ACCOUNT_EXISTS') {
        expect(texts).toEqual([expect.stringContaining('already has a Bhorsha account')]);
        expect(texts[0]).not.toMatch(/\d{6}/);
      } else {
        expect(texts).toEqual([]);
      }
      // A send is counted whatever was texted.
      expect(ctx.statements()[0].sql).toContain('INSERT INTO otp_codes');
    }
    expect(answers).toEqual([
      { sentTo: '+8801•••••5678', expiresInSeconds: 300, resendAfterSeconds: 60 },
      { sentTo: '+8801•••••5678', expiresInSeconds: 300, resendAfterSeconds: 60 },
      { sentTo: '+8801•••••5678', expiresInSeconds: 300, resendAfterSeconds: 60 },
    ]);
  });

  it('sends one code a minute to a phone, taking the refused send back', async () => {
    const ctx = setup({ counts: { ...quiet, phoneSends: 2, lastAgo: 20 } });
    const error = await caught(ctx.service.send(PHONE, OtpPurpose.SIGN_UP, '10.0.0.1'));
    expect(error.getStatus()).toBe(429);
    expect(error.getResponse()).toMatchObject({ code: 'TOO_MANY_REQUESTS', details: { retryAfterSeconds: 40 } });
    expect(ctx.statements()[2]).toEqual({ sql: 'DELETE FROM otp_codes WHERE id = $1', params: [9] });
    expect(ctx.sms.send).not.toHaveBeenCalled();
  });

  it('limits the codes an hour per phone and per network', async () => {
    const settings = { OTP_SENDS_PER_PHONE_HOUR: '3', OTP_SENDS_PER_IP_HOUR: '10' };
    const phone = await caught(
      setup({ counts: { ...quiet, phoneSends: 4, lastAgo: 300, phoneFreeIn: 1500 }, settings }).service.send(
        PHONE,
        OtpPurpose.SIGN_UP,
        '10.0.0.1',
      ),
    );
    expect(phone.message).toBe('Too many codes for this phone: ask again in 25 minutes');

    const network = await caught(
      setup({ counts: { ...quiet, networkSends: 11, networkFreeIn: 59 }, settings }).service.send(
        PHONE,
        OtpPurpose.SIGN_UP,
        '10.0.0.1',
      ),
    );
    expect(network.message).toBe('Too many codes from this network: ask again in 1 minute');

    // No address (a request with no socket): only the phone counts.
    await expect(
      setup({ counts: { ...quiet, networkSends: 11 }, settings }).service.send(PHONE, OtpPurpose.SIGN_UP, null),
    ).resolves.toBeDefined();
  });

  it('is 503 when the text could not be sent, and that send does not count', async () => {
    const ctx = setup();
    ctx.sms.send.mockRejectedValue(new Error('gateway down'));
    await expect(ctx.service.send(PHONE, OtpPurpose.SIGN_UP, null)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(ctx.statements().at(-1)).toEqual({ sql: 'DELETE FROM otp_codes WHERE id = $1', params: [9] });
  });
});

describe('OtpService.check', () => {
  it('accepts the right code, counting the try in the same statement', async () => {
    const sender = setup();
    const { code, hash } = await sendCode(sender);
    const ctx = setup({ tried: [{ id: 9, code_hash: hash, attempts: 1 }] });

    await expect(ctx.service.check(PHONE, OtpPurpose.SIGN_UP, code)).resolves.toBe(9);
    const [update] = ctx.statements();
    expect(update.sql).toContain('SET attempts = attempts + 1');
    expect(update.sql).toContain('used_at IS NULL AND expires_at > now() AND attempts < $3');
    expect(update.params).toEqual([PHONE, OtpPurpose.SIGN_UP, OTP_MAX_TRIES]);
  });

  it.each([
    [1, 'Wrong code: 4 tries left', 4],
    [4, 'Wrong code: 1 try left', 1],
    [5, 'Wrong code: ask for a new one', 0],
  ])('after %i tries a wrong code says: %s', async (attempts, message, triesLeft) => {
    const { code, hash } = await sendCode(setup());
    const wrong = code === '000000' ? '000001' : '000000';
    const ctx = setup({ tried: [{ id: 9, code_hash: hash, attempts }] });

    const error = await caught(ctx.service.check(PHONE, OtpPurpose.SIGN_UP, wrong));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({ code: 'OTP_INVALID', message, details: { triesLeft } });
  });

  it('binds a code to its purpose: a sign-up code does not reset a password', async () => {
    const { code, hash } = await sendCode(setup(), OtpPurpose.SIGN_UP);
    const ctx = setup({ tried: [{ id: 9, code_hash: hash, attempts: 1 }] });
    await expect(ctx.service.check(PHONE, OtpPurpose.PASSWORD_RESET, code)).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    [[], 'No code was sent to this phone: ask for one first'],
    [[{ used: true, expired: false, attempts: 1 }], 'This code was already used: ask for a new one'],
    [[{ used: false, expired: false, attempts: 5 }], 'Too many wrong codes: ask for a new one'],
    [[{ used: false, expired: true, attempts: 1 }], 'The code has expired: ask for a new one'],
  ])('when no code could be tried, says why (%j)', async (latest, message) => {
    const ctx = setup({ latest });
    const error = await caught(ctx.service.check(PHONE, OtpPurpose.SIGN_UP, '123456'));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe(message);
  });
});

describe('OtpService.consume', () => {
  it("uses a code up once, in the caller's transaction", async () => {
    const { service } = setup();
    const runner = { query: vi.fn().mockResolvedValueOnce({ records: [{ id: 9 }] }).mockResolvedValueOnce({ records: [] }) };

    await expect(service.consume(runner as never, 9)).resolves.toBeUndefined();
    expect(runner.query).toHaveBeenCalledWith(expect.stringContaining('used_at IS NULL'), [9], true);
    await expect(service.consume(runner as never, 9)).rejects.toThrow('This code was already used');
  });
});
