import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Role } from './entities/user.entity.js';
import { endedMessage, SessionsService } from './sessions.service.js';

const SID = '1b4e28ba-2fa1-11d2-883f-0016d3cca427';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** The refresh-token row a lookup finds, joined with its session and user. */
function found(overrides: Record<string, unknown> = {}) {
  return {
    id: 3,
    used: false,
    justUsed: false,
    expired: false,
    sessionId: SID,
    revokedReason: null,
    userId: 7,
    role: Role.DRIVER,
    isActive: true,
    ...overrides,
  };
}

interface Setup {
  /** What the refresh-token lookup finds. */
  lookup?: Record<string, unknown>[];
  /** Whether a token issued after the looked-up one was used. */
  laterUsed?: boolean;
  /** The user row start() locks and reads again. */
  current?: Record<string, unknown>[];
}

function setup({ lookup = [], laterUsed = false, current = [{ passwordHash: 'hash-1', isActive: true, role: Role.RIDER }] }: Setup = {}) {
  const runner = {
    connect: vi.fn(),
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    release: vi.fn(),
    query: vi.fn(async (sql: string, _params?: unknown[], _structured?: boolean) => {
      if (sql.includes('FROM refresh_tokens t')) {
        return { records: lookup };
      }
      if (sql.includes('AS "laterUsed"')) {
        return { records: [{ laterUsed }] };
      }
      if (sql.startsWith('SELECT password_hash')) {
        return { records: current };
      }
      return { records: [] };
    }),
  };
  const dataSource = { createQueryRunner: vi.fn(() => runner), query: vi.fn() };
  const jwt = { signAsync: vi.fn().mockResolvedValue('signed.jwt') };
  const config = { get: vi.fn(() => undefined) };
  const service = new SessionsService(dataSource as never, jwt as never, config as never);
  const statements = () => runner.query.mock.calls.map(([sql, params]) => ({ sql: String(sql), params }));
  return { service, runner, dataSource, jwt, statements };
}

describe('SessionsService.start', () => {
  it('starts a rider session: a signed token naming it and a refresh token stored only as a hash', async () => {
    const { service, jwt, statements } = setup();

    const tokens = await service.start({ id: 7, passwordHash: 'hash-1' }, { ip: '10.0.0.1', deviceName: 'Galaxy A15' });

    expect(tokens.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(jwt.signAsync).toHaveBeenCalledWith({ sub: 7, role: Role.RIDER, sid: tokens.sessionId });
    expect(tokens).toMatchObject({ accessToken: 'signed.jwt', tokenType: 'Bearer', expiresIn: '15m', refreshExpiresInDays: 30 });
    expect(tokens.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const run = statements();
    expect(run[0].sql).toContain('FROM users WHERE id = $1 FOR NO KEY UPDATE');
    expect(run.map((s) => s.sql).join('\n')).not.toContain('OTHER_DEVICE');
    expect(run[1].sql).toContain('INSERT INTO auth_sessions');
    expect(run[1].params).toEqual([tokens.sessionId, 7, null, 'Galaxy A15', null, '10.0.0.1']);
    expect(run[2].sql).toContain('INSERT INTO refresh_tokens');
    expect(run[2].params).toEqual([tokens.sessionId, sha256(tokens.refreshToken), 30]);
  });

  it('logs a driver out of every other device first (one device per driver)', async () => {
    const { service, jwt, statements } = setup({ current: [{ passwordHash: 'hash-1', isActive: true, role: Role.DRIVER }] });

    await service.start({ id: 12, passwordHash: 'hash-1' }, {});

    const run = statements();
    expect(run[0].params).toEqual([12]);
    expect(run[1].sql).toContain('UPDATE auth_sessions SET revoked_at = now()');
    expect(run[1].params).toEqual([12, 'OTHER_DEVICE']);
    expect(run[2].sql).toContain('INSERT INTO auth_sessions');
    expect(jwt.signAsync).toHaveBeenCalledWith(expect.objectContaining({ role: Role.DRIVER }));
  });

  it('starts nothing when the password changed or the account was deactivated since it was checked', async () => {
    const changed = setup({ current: [{ passwordHash: 'hash-2', isActive: true, role: Role.RIDER }] });
    await expect(changed.service.start({ id: 7, passwordHash: 'hash-1' }, {})).rejects.toThrow(
      new UnauthorizedException('Invalid phone or password'),
    );
    expect(changed.runner.rollbackTransaction).toHaveBeenCalled();

    const deactivated = setup({ current: [{ passwordHash: 'hash-1', isActive: false, role: Role.RIDER }] });
    await expect(deactivated.service.start({ id: 7, passwordHash: 'hash-1' }, {})).rejects.toBeInstanceOf(ForbiddenException);
    expect(deactivated.statements()).toHaveLength(1);
  });
});

describe('SessionsService.refresh', () => {
  it('swaps a refresh token for a new pair and spends the old one', async () => {
    const { service, runner, statements } = setup({ lookup: [found()] });

    const tokens = await service.refresh('old-refresh-token-0123456789', '10.0.0.2');

    const run = statements();
    expect(run[0].params).toEqual([sha256('old-refresh-token-0123456789')]);
    expect(run[0].sql).toContain('FOR NO KEY UPDATE OF t, s');
    expect(run[1]).toEqual({ sql: 'UPDATE refresh_tokens SET used_at = now() WHERE id = $1', params: [3] });
    expect(run[2].params).toEqual([SID, sha256(tokens.refreshToken), 30]);
    expect(run[3].params).toEqual([SID, '10.0.0.2']);
    expect(tokens).toMatchObject({ userId: 7, sessionId: SID, accessToken: 'signed.jwt' });
    expect(tokens.refreshToken).not.toBe('old-refresh-token-0123456789');
    expect(runner.commitTransaction).toHaveBeenCalledTimes(1);
  });

  it('ends the session when a spent refresh token comes back, and keeps that', async () => {
    const { service, runner, statements } = setup({ lookup: [found({ used: true })] });

    await expect(service.refresh('stolen-copy-0123456789', null)).rejects.toThrow(
      new UnauthorizedException(endedMessage('TOKEN_REUSED')),
    );
    const end = statements()[1];
    expect(end.sql).toContain('UPDATE auth_sessions SET revoked_at = now(), revoked_reason = $2 WHERE id = $1');
    expect(end.params).toEqual([SID, 'TOKEN_REUSED']);
    expect(runner.commitTransaction).toHaveBeenCalledTimes(1);
    expect(runner.rollbackTransaction).not.toHaveBeenCalled();
  });

  it('treats a token spent seconds ago, whose replacement is unused, as a retry: a new pair, no logout', async () => {
    const { service, statements } = setup({ lookup: [found({ used: true, justUsed: true })], laterUsed: false });

    const tokens = await service.refresh('retried-token-0123456789', null);

    const run = statements();
    expect(run[1].sql).toContain('AS "laterUsed"');
    expect(run[1].params).toEqual([SID, 3]);
    // The token in the lost answer is replaced, so the session keeps one live token.
    expect(run[2]).toEqual({
      sql: 'UPDATE refresh_tokens SET used_at = now() WHERE session_id = $1 AND used_at IS NULL',
      params: [SID],
    });
    expect(run[3].sql).toContain('INSERT INTO refresh_tokens');
    expect(run.map((s) => s.sql).join('\n')).not.toContain('TOKEN_REUSED');
    expect(tokens.sessionId).toBe(SID);
  });

  it('ends the session for a token spent seconds ago once its replacement was used', async () => {
    const { service, statements } = setup({ lookup: [found({ used: true, justUsed: true })], laterUsed: true });
    await expect(service.refresh('stolen-copy-0123456789', null)).rejects.toThrow(endedMessage('TOKEN_REUSED'));
    expect(statements()[2].params).toEqual([SID, 'TOKEN_REUSED']);
  });

  it('ends the session of a deactivated account', async () => {
    const { service, statements } = setup({ lookup: [found({ isActive: false })] });
    await expect(service.refresh('refresh-token-0123456789', null)).rejects.toThrow('Account deactivated');
    expect(statements()[1].params).toEqual([SID, 'DEACTIVATED']);
  });

  it.each([
    [[], 'Invalid refresh token: log in again'],
    [[found({ revokedReason: 'OTHER_DEVICE' })], 'Logged out: your account was logged in on another device'],
    [[found({ expired: true })], 'The login has expired: log in again'],
  ])('refuses %j without changing anything', async (lookup, message) => {
    const { service, statements } = setup({ lookup });
    await expect(service.refresh('refresh-token-0123456789', null)).rejects.toThrow(new UnauthorizedException(message));
    expect(statements()).toHaveLength(1);
  });
});

describe('SessionsService.prune', () => {
  it('removes ended sessions after 30 days, abandoned ones once their token expired, and old spent tokens', async () => {
    const { service, dataSource } = setup();
    await service.prune();
    expect(dataSource.query.mock.calls).toEqual([
      [`DELETE FROM auth_sessions WHERE revoked_at < now() - interval '30 days'`],
      ['DELETE FROM auth_sessions WHERE revoked_at IS NULL AND last_used_at < now() - make_interval(days => $1)', [31]],
      [`DELETE FROM refresh_tokens WHERE used_at < now() - interval '7 days'`],
    ]);
  });
});

describe('SessionsService.authenticate', () => {
  const user = { id: 7, role: Role.DRIVER, isActive: true, suspendedUntil: null, sessionUser: 7, revokedReason: null };

  it('returns the user with the session of the token', async () => {
    const { service, dataSource } = setup();
    dataSource.query.mockResolvedValue([user]);
    await expect(service.authenticate({ sub: 7, role: Role.DRIVER, sid: SID })).resolves.toEqual({
      id: 7,
      role: Role.DRIVER,
      suspendedUntil: null,
      sessionId: SID,
    });
    expect(dataSource.query.mock.calls[0][1]).toEqual([7, SID]);
  });

  it.each([
    [{ sub: 7, role: Role.DRIVER }, 'Missing or invalid access token'],
    [{ sub: 7, role: Role.DRIVER, sid: 'not-a-uuid' }, 'Missing or invalid access token'],
    [{ sub: Number.NaN, role: Role.DRIVER, sid: SID }, 'Missing or invalid access token'],
  ])('refuses a token without a proper session (%j)', async (payload, message) => {
    const { service, dataSource } = setup();
    await expect(service.authenticate(payload)).rejects.toThrow(new UnauthorizedException(message));
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it.each([
    [[], 'Account not found or deactivated'],
    [[{ ...user, isActive: false }], 'Account not found or deactivated'],
    [[{ ...user, sessionUser: null }], 'Logged out: log in again'],
    [[{ ...user, sessionUser: 8 }], 'Logged out: log in again'],
    [[{ ...user, revokedReason: 'OTHER_DEVICE' }], 'Logged out: your account was logged in on another device'],
    [[{ ...user, revokedReason: 'PASSWORD_RESET' }], 'Logged out: the password was changed'],
  ])('refuses %j', async (rows, message) => {
    const { service, dataSource } = setup();
    dataSource.query.mockResolvedValue(rows);
    await expect(service.authenticate({ sub: 7, role: Role.DRIVER, sid: SID })).rejects.toThrow(
      new UnauthorizedException(message),
    );
  });
});

describe('SessionsService.logout', () => {
  it('ends the session of the token', async () => {
    const { service, statements } = setup();
    await expect(service.logout({ id: 7, role: Role.RIDER, suspendedUntil: null, sessionId: SID })).resolves.toEqual({
      message: 'Logged out',
    });
    expect(statements()[0].params).toEqual([SID, 'LOGOUT']);
  });

  it('is 400 for a request with no session (the development x-user-id header)', async () => {
    const { service } = setup();
    await expect(service.logout({ id: 7, role: Role.RIDER, suspendedUntil: null })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('SessionsService.onSessionEnded and liveSessionIds', () => {
  const OTHER = '2c5ea4c0-4067-11e9-8bad-9b1deb4d3b7d';
  const user = { id: 7, role: Role.RIDER, suspendedUntil: null, sessionId: SID };

  it('tells the listeners after a logout is committed', async () => {
    const { service, runner } = setup();
    const heard: string[] = [];
    runner.commitTransaction.mockImplementation(() => void heard.push('commit'));
    service.onSessionEnded((sessionId) => void heard.push(`ended ${sessionId}`));
    await service.logout(user);
    expect(heard).toEqual(['commit', `ended ${SID}`]);
  });

  it('a failing listener does not fail the logout', async () => {
    const { service } = setup();
    service.onSessionEnded(() => {
      throw new Error('socket closed');
    });
    await expect(service.logout(user)).resolves.toEqual({ message: 'Logged out' });
  });

  it('liveSessionIds returns the sessions that are not revoked and whose user is active, in one query', async () => {
    const { service, dataSource } = setup();
    dataSource.query.mockResolvedValue([{ id: SID }]);
    const live = await service.liveSessionIds([SID, OTHER, 'not-a-uuid']);
    expect([...live]).toEqual([SID]);
    expect(dataSource.query).toHaveBeenCalledTimes(1);
    const [sql, params] = dataSource.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('revoked_at IS NULL');
    expect(sql).toContain('is_active');
    expect(params).toEqual([[SID, OTHER]]); // a malformed id never reaches the query
  });

  it('liveSessionIds asks nothing for an empty list', async () => {
    const { service, dataSource } = setup();
    expect((await service.liveSessionIds([])).size).toBe(0);
    expect(dataSource.query).not.toHaveBeenCalled();
  });
});
