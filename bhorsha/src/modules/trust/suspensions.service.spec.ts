import { Logger, NotFoundException } from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';
import type { NotifyService } from '../notify/notify.service.js';
import type { LocationService } from '../realtime/location.service.js';
import { SuspensionsService, type SuspensionRow, type UserLock } from './suspensions.service.js';

const NOW = new Date('2026-12-07T10:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

interface Scene {
  /** What the counted-strikes query returns. */
  counted?: { id: number; used: boolean }[];
  /** The live suspensions the strike belongs to. */
  live?: Partial<SuspensionRow>[];
  /** The latest end among the suspensions left. */
  leftEnds?: Date | null;
  userUntil?: Date | null;
  noUser?: boolean;
  /** How many driver profiles the OFFLINE update changed (0 for a rider). */
  offlined?: number;
}

function setup(scene: Scene = {}) {
  const { counted = [], live = [], leftEnds = null, userUntil = null, noUser = false, offlined = 0 } = scene;
  const query = vi.fn(async (sql: string, _params: unknown[] = []) => {
    if (sql.includes('FROM users WHERE id=$1 FOR NO KEY UPDATE')) {
      return noUser ? [] : [{ id: 5, email: 'a@b.test', full_name: 'Rahim <b>', suspended_until: userUntil }];
    }
    if (sql.includes('FROM strikes s')) {
      return counted;
    }
    if (sql.includes('INSERT INTO suspensions')) {
      return [
        { id: 70, user_id: 5, strike_count: 3, starts_at: NOW, ends_at: day(7), previous_until: null },
      ];
    }
    if (sql.includes("SET status='OFFLINE'")) {
      return [{ n: offlined }];
    }
    if (sql.includes('FROM suspensions x')) {
      return live;
    }
    if (sql.includes('max(ends_at)')) {
      return [{ ends_at: leftEnds }];
    }
    return [];
  });
  const sendEmail = vi.fn().mockResolvedValue(true);
  const driverOffline = vi.fn().mockResolvedValue(undefined);
  const service = new SuspensionsService(
    { query } as unknown as DataSource,
    { sendEmail } as unknown as NotifyService,
    { driverOffline } as unknown as LocationService,
  );
  const m = { query } as unknown as EntityManager;
  const calls = (part: string) => query.mock.calls.filter(([sql]) => sql.includes(part));
  const user: UserLock = { id: 5, email: 'a@b.test', full_name: 'Rahim <b>', suspended_until: userUntil };
  return { service, m, query, calls, sendEmail, user, driverOffline };
}

const fresh = (...ids: number[]) => ids.map((id) => ({ id, used: false }));

describe('SuspensionsService.suspendIfDue', () => {
  it('counts only ACTIVE, unexpired strikes without a pending appeal (in the SQL)', async () => {
    const { service, m, user, calls } = setup({ counted: fresh(1, 2) });

    await service.suspendIfDue(m, user);

    const [[sql]] = calls('FROM strikes s');
    expect(sql).toContain("s.status = 'ACTIVE'");
    expect(sql).toContain('s.expires_at > now()');
    expect(sql).toMatch(/NOT EXISTS \(SELECT 1 FROM appeals a WHERE a\.strike_id = s\.id AND a\.status = 'PENDING'\)/);
  });

  it('does not suspend at 2 counted strikes (the others appealed, overturned or expired)', async () => {
    const { service, m, user, calls } = setup({ counted: fresh(1, 2) });

    await expect(service.suspendIfDue(m, user)).resolves.toBeNull();
    expect(calls('INSERT INTO suspensions')).toHaveLength(0);
    expect(calls('UPDATE users')).toHaveLength(0);
  });

  it('suspends at the 3rd strike for exactly 7 days and links the 3 strikes', async () => {
    const { service, m, user, calls } = setup({ counted: fresh(1, 2, 3) });

    const suspension = await service.suspendIfDue(m, user);

    expect(suspension).toMatchObject({ id: 70, user_id: 5 });
    const [[sql, params]] = calls('INSERT INTO suspensions');
    expect(sql).toContain("starts_at, ends_at");
    expect(sql).toContain("now(), now() + interval '7 days'");
    expect(params).toEqual([5, 3, null]);
    const [[, links]] = calls('INSERT INTO suspension_strikes');
    expect(links).toEqual([70, [1, 2, 3]]);
    const [[usql, uparams]] = calls('UPDATE users');
    expect(usql).toContain('GREATEST(suspended_until');
    expect(uparams).toEqual([5, day(7)]);
  });

  it('keeps the value it replaces, so lifting can restore it', async () => {
    const admin = day(30);
    const { service, m, user, calls } = setup({ counted: fresh(1, 2, 3), userUntil: admin });

    await service.suspendIfDue(m, user);

    expect(calls('INSERT INTO suspensions')[0][1]).toEqual([5, 3, admin]);
    expect(calls('INSERT INTO suspensions')[0][0]).toContain('CASE WHEN $3::timestamptz > now()');
  });

  it('a 4th strike during a suspension does not start a second one from the same strikes', async () => {
    const counted = [...[1, 2, 3].map((id) => ({ id, used: true })), { id: 4, used: false }];
    const { service, m, user, calls } = setup({ counted });

    await expect(service.suspendIfDue(m, user)).resolves.toBeNull();
    expect(calls('INSERT INTO suspensions')).toHaveLength(0);
    expect(calls('INSERT INTO suspension_strikes')).toHaveLength(0);
  });

  it('suspends again once 3 strikes are free of any live suspension', async () => {
    const counted = [{ id: 1, used: true }, ...fresh(2, 3, 4)];
    const { service, m, user, calls } = setup({ counted });

    await expect(service.suspendIfDue(m, user)).resolves.not.toBeNull();
    expect(calls('INSERT INTO suspension_strikes')[0][1]).toEqual([70, [2, 3, 4]]);
  });

  it('only counts strikes that no live suspension used (lifted suspensions free them)', async () => {
    const { service, m, user, calls } = setup({ counted: fresh(1, 2, 3) });
    await service.suspendIfDue(m, user);
    expect(calls('FROM strikes s')[0][0]).toContain('x.lifted_at IS NULL');
  });
});

describe('SuspensionsService.reconsider', () => {
  it('locks the user before it counts', async () => {
    const { service, m, query } = setup({ counted: fresh(1, 2, 3) });

    await service.reconsider(m, 5, 9, 'STRIKE_REVOKED');

    expect(query.mock.calls[0][0]).toContain('FROM users WHERE id=$1 FOR NO KEY UPDATE');
    expect(query.mock.calls[1][0]).toContain('FROM strikes s');
  });

  it('lifts nothing while the user still has 3 counted strikes', async () => {
    const { service, m, calls } = setup({ counted: fresh(1, 2, 3), live: [{ id: 70 }] });

    await expect(service.reconsider(m, 5, 9, 'STRIKE_REVOKED')).resolves.toEqual([]);
    expect(calls('UPDATE suspensions')).toHaveLength(0);
  });

  it('lifts the suspension of a revoked strike and restores suspended_until to null', async () => {
    const { service, m, calls } = setup({
      counted: fresh(1, 2),
      live: [{ id: 70, ends_at: day(7), previous_until: null }],
      userUntil: day(7),
    });

    await expect(service.reconsider(m, 5, 9, 'STRIKE_REVOKED')).resolves.toEqual([70]);

    expect(calls('UPDATE suspensions')[0][1]).toEqual([[70], 'STRIKE_REVOKED']);
    expect(calls('UPDATE users')[0][1]).toEqual([5, null]);
  });

  it('records APPEAL_ACCEPTED when an accepted appeal lifts it', async () => {
    const { service, m, calls } = setup({
      counted: fresh(1, 2),
      live: [{ id: 70, ends_at: day(7), previous_until: null }],
      userUntil: day(7),
    });

    await service.reconsider(m, 5, 9, 'APPEAL_ACCEPTED');

    expect(calls('UPDATE suspensions')[0][1]).toEqual([[70], 'APPEAL_ACCEPTED']);
  });

  it('restores the value from before the suspension (an admin\'s longer one)', async () => {
    const admin = day(30);
    const { service, m, calls } = setup({
      counted: fresh(1, 2),
      live: [{ id: 70, ends_at: day(7), previous_until: admin }],
      userUntil: admin,
    });

    await service.reconsider(m, 5, 9, 'STRIKE_REVOKED');

    expect(calls('UPDATE users')[0][1]).toEqual([5, admin]);
  });

  it('sets suspended_until to the latest end among the suspensions left', async () => {
    const { service, m, calls } = setup({
      counted: fresh(1, 2),
      live: [{ id: 70, ends_at: day(3), previous_until: null }],
      leftEnds: day(6),
      userUntil: day(6),
    });

    await service.reconsider(m, 5, 9, 'STRIKE_REVOKED');

    expect(calls('UPDATE users')[0][1]).toEqual([5, day(6)]);
  });

  it('never makes suspended_until later than it was', async () => {
    const { service, m, calls } = setup({
      counted: fresh(1, 2),
      live: [{ id: 70, ends_at: day(7), previous_until: day(30) }],
      userUntil: day(10),
    });

    await service.reconsider(m, 5, 9, 'STRIKE_REVOKED');

    expect(calls('UPDATE users')[0][1]).toEqual([5, day(10)]);
  });

  it('leaves a user free whom an admin has freed meanwhile', async () => {
    const { service, m, calls } = setup({
      counted: fresh(1, 2),
      live: [{ id: 70, ends_at: day(7), previous_until: day(30) }],
      userUntil: null,
    });

    await service.reconsider(m, 5, 9, 'STRIKE_REVOKED');

    expect(calls('UPDATE users')[0][1]).toEqual([5, null]);
  });

  it('leaves a later value an admin set by hand alone', async () => {
    const { service, m, calls } = setup({
      counted: fresh(1, 2),
      live: [{ id: 70, ends_at: day(7), previous_until: null }],
      userUntil: day(90),
    });

    await service.reconsider(m, 5, 9, 'STRIKE_REVOKED');

    expect(calls('UPDATE suspensions')).toHaveLength(1);
    expect(calls('UPDATE users')).toHaveLength(0);
  });

  it('does nothing for a strike that belongs to no live suspension', async () => {
    const { service, m, calls } = setup({ counted: fresh(1, 2), live: [] });

    await expect(service.reconsider(m, 5, 9, 'STRIKE_REVOKED')).resolves.toEqual([]);
    expect(calls('UPDATE suspensions')).toHaveLength(0);
    expect(calls('UPDATE users')).toHaveLength(0);
  });

  it('answers 404 for a user that does not exist', async () => {
    const { service, m } = setup({ noUser: true });

    await expect(service.reconsider(m, 5, 9, 'STRIKE_REVOKED')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('SuspensionsService driver going offline', () => {
  it('sets an ONLINE driver OFFLINE in the same transaction as the suspension', async () => {
    const { service, m, user, calls } = setup({ counted: fresh(1, 2, 3), offlined: 1 });

    const suspension = await service.suspendIfDue(m, user);

    const [[sql, params]] = calls("SET status='OFFLINE'");
    expect(sql).toContain('driver_profiles');
    expect(sql).toContain("status <> 'OFFLINE'");
    expect(params).toEqual([5]);
    expect(suspension?.driver_went_offline).toBe(true);
  });

  it('marks a rider (no driver profile changed) as not offlined', async () => {
    const { service, m, user } = setup({ counted: fresh(1, 2, 3), offlined: 0 });

    expect((await service.suspendIfDue(m, user))?.driver_went_offline).toBe(false);
  });

  it('touches no driver profile when nothing is due', async () => {
    const { service, m, user, calls } = setup({ counted: fresh(1, 2) });

    await service.suspendIfDue(m, user);

    expect(calls("SET status='OFFLINE'")).toHaveLength(0);
  });

  it('removes the driver from the live GEO sets after the commit, and survives a failure', async () => {
    const { service, user, driverOffline } = setup();
    const suspension = { id: 70, user_id: 5, strike_count: 3, ends_at: day(7), driver_went_offline: true } as SuspensionRow;

    await service.notifySuspended(user, suspension);
    expect(driverOffline).toHaveBeenCalledWith(5);

    driverOffline.mockRejectedValueOnce(new Error('redis down'));
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await expect(service.notifySuspended(user, suspension)).resolves.toBeUndefined();
  });

  it('does not touch the GEO sets for a rider', async () => {
    const { service, user, driverOffline } = setup();

    await service.notifySuspended(user, { id: 70, ends_at: day(7), strike_count: 3, driver_went_offline: false } as SuspensionRow);

    expect(driverOffline).not.toHaveBeenCalled();
  });
});

describe('SuspensionsService.notifySuspended', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  const suspension = { id: 70, user_id: 5, strike_count: 3, starts_at: NOW, ends_at: day(7) } as SuspensionRow;

  it('emails the user, with their name escaped', async () => {
    const { service, user, sendEmail } = setup();

    await service.notifySuspended(user, suspension);

    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'a@b.test', html: expect.stringContaining('Rahim &#60;b&#62;') }),
    );
  });

  it('sends nothing to a user without an email', async () => {
    const { service, user, sendEmail } = setup();

    await service.notifySuspended({ ...user, email: null }, suspension);

    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('never throws when the email fails', async () => {
    const { service, user, sendEmail } = setup();
    sendEmail.mockRejectedValueOnce(new Error('smtp down'));
    await expect(service.notifySuspended(user, suspension)).resolves.toBeUndefined();

    sendEmail.mockResolvedValueOnce(false);
    await expect(service.notifySuspended(user, suspension)).resolves.toBeUndefined();
  });
});

describe('SuspensionsService.listFor', () => {
  it('pages the suspensions of a user, newest first', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([{ count: 12 }])
      .mockResolvedValueOnce([{ id: 70, active: true, strikeIds: [1, 2, 3] }]);
    const service = new SuspensionsService({ query } as unknown as DataSource, {} as NotifyService, {} as LocationService);

    const page = await service.listFor(5, 2, 10);

    expect(page).toEqual({ data: [{ id: 70, active: true, strikeIds: [1, 2, 3] }], meta: { page: 2, limit: 10, total: 12 } });
    expect(query.mock.calls[1][0]).toContain('ORDER BY x.id DESC');
    expect(query.mock.calls[1][1]).toEqual([5, 10, 10]);
  });
});
