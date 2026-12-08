import { ForbiddenException, Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { AuditContext, AuditLogsService } from '../audit/audit-logs.service.js';
import type { Principal } from '../../common/guards/support-auth.js';
import { AppealsService } from './appeals.service.js';
import { StrikesService } from './strikes.service.js';
import type { SuspensionRow, SuspensionsService, UserLock } from './suspensions.service.js';

const officer: Principal = { id: 2, role: 'SUPPORT' };
const other: Principal = { id: 3, role: 'ADMIN' };
const rider: Principal = { id: 5, role: 'RIDER' };
const ctx: AuditContext = { userId: 2, requestId: 'r-1' };
const locked: UserLock = { id: 5, email: 'a@b.test', full_name: 'Rahim', suspended_until: null };
const suspension = { id: 70, user_id: 5, strike_count: 3 } as SuspensionRow;

function suspensionsMock(due: SuspensionRow | null) {
  const order: string[] = [];
  const mock = {
    lockUser: vi.fn(async () => {
      order.push('lock');
      return locked;
    }),
    suspendIfDue: vi.fn(async () => {
      order.push('count');
      return due;
    }),
    reconsider: vi.fn(async () => {
      order.push('reconsider');
      return [];
    }),
    notifySuspended: vi.fn(async () => {
      order.push('email');
    }),
  };
  return { mock, order };
}

function strikes(due: SuspensionRow | null) {
  const { mock, order } = suspensionsMock(due);
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM support_cases')) {
      return [{ id: 1, status: 'UPHELD', subject_id: 5 }];
    }
    if (sql.includes('INSERT INTO strikes')) {
      order.push('insert');
      return [{ id: 9, user_id: 5 }];
    }
    if (sql.includes('FROM strikes WHERE id=$1 FOR UPDATE')) {
      return [{ id: 9, user_id: 5, status: 'ACTIVE' }];
    }
    if (sql.includes('UPDATE strikes')) {
      return [[{ id: 9, status: 'REVOKED' }], 1];
    }
    return [];
  });
  const db = {
    transaction: async (work: (m: { query: typeof query }) => unknown) => {
      const result = await work({ query });
      order.push('commit');
      return result;
    },
  };
  const service = new StrikesService(
    db as unknown as DataSource,
    { record: vi.fn() } as unknown as AuditLogsService,
    mock as unknown as SuspensionsService,
  );
  return { service, mock, order };
}

describe('StrikesService.create and suspension', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('locks the user before the strike is inserted and counted, and emails after the commit', async () => {
    const { service, order } = strikes(suspension);

    await expect(service.create(officer, ctx, { caseId: 1, userId: 5, reason: 'x' })).resolves.toMatchObject({ id: 9 });

    expect(order).toEqual(['lock', 'insert', 'count', 'commit', 'email']);
  });

  it('sends no email when the strike did not suspend anyone', async () => {
    const { service, mock } = strikes(null);

    await service.create(officer, ctx, { caseId: 1, userId: 5, reason: 'x' });

    expect(mock.notifySuspended).not.toHaveBeenCalled();
  });
});

describe('StrikesService.revoke and suspension', () => {
  it('recounts under the user lock in the same transaction', async () => {
    const { service, mock, order } = strikes(null);

    await service.revoke(officer, ctx, 9);

    expect(mock.reconsider).toHaveBeenCalledWith(expect.anything(), 5, 9, 'STRIKE_REVOKED');
    expect(order).toEqual(['reconsider', 'commit']);
  });
});

function appeals(opts: { strikeUserId?: number; appealStatus?: string; due?: SuspensionRow } = {}) {
  const { mock, order } = suspensionsMock(opts.due ?? null);
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM appeals a')) {
      return [
        { id: 4, strike_id: 9, status: opts.appealStatus ?? 'PENDING', user_id: opts.strikeUserId ?? 5, issued_by: 8, strike_status: 'ACTIVE' },
      ];
    }
    if (sql.includes('UPDATE appeals')) {
      return [[{ id: 4, status: 'ACCEPTED' }], 1];
    }
    if (sql.includes('FROM strikes WHERE id=$1 FOR UPDATE')) {
      return [{ id: 9, user_id: 5, status: 'ACTIVE' }];
    }
    if (sql.includes('UPDATE strikes')) {
      return [[{ id: 9, status: 'OVERTURNED' }], 1];
    }
    if (sql.includes('INSERT INTO appeals')) {
      return [{ id: 4 }];
    }
    return [];
  });
  const db = { transaction: async (work: (m: { query: typeof query }) => unknown) => work({ query }) };
  const service = new AppealsService(
    db as unknown as DataSource,
    { record: vi.fn() } as unknown as AuditLogsService,
    mock as unknown as SuspensionsService,
  );
  return { service, mock, order, query };
}

describe('AppealsService and suspension', () => {
  it('an accepted appeal recounts and can lift the suspension', async () => {
    const { service, mock } = appeals();

    await service.decide(other, ctx, 4, { status: 'ACCEPTED', decisionReason: 'Wrong driver' });

    expect(mock.reconsider).toHaveBeenCalledWith(expect.anything(), 5, 9, 'APPEAL_ACCEPTED');
  });

  it('a rejected appeal lifts nothing', async () => {
    const { service, mock } = appeals();

    await service.decide(other, ctx, 4, { status: 'REJECTED', decisionReason: 'Fair strike' });

    expect(mock.reconsider).not.toHaveBeenCalled();
  });

  it('a rejected appeal puts the strike back in the count: locks the user and suspends if due, then emails', async () => {
    const { service, mock, order } = appeals({ due: suspension });

    await service.decide(other, ctx, 4, { status: 'REJECTED', decisionReason: 'Fair strike' });

    expect(mock.lockUser).toHaveBeenCalledWith(expect.anything(), 5);
    expect(mock.suspendIfDue).toHaveBeenCalledWith(expect.anything(), locked);
    expect(order).toEqual(['lock', 'count', 'email']);
  });

  it('a rejected appeal that makes no 3rd counted strike sends no email', async () => {
    const { service, mock } = appeals();

    await service.decide(other, ctx, 4, { status: 'REJECTED', decisionReason: 'Fair strike' });

    expect(mock.suspendIfDue).toHaveBeenCalled();
    expect(mock.notifySuspended).not.toHaveBeenCalled();
  });

  it('an accepted appeal never runs the suspension count', async () => {
    const { service, mock } = appeals();

    await service.decide(other, ctx, 4, { status: 'ACCEPTED', decisionReason: 'Wrong driver' });

    expect(mock.suspendIfDue).not.toHaveBeenCalled();
  });

  it('filing an appeal does not lift a running suspension, and a suspended user can still file it', async () => {
    const { service, mock, query } = appeals();

    await expect(service.submit(rider, ctx, 9, { statement: 'It was not me' })).resolves.toMatchObject({ id: 4 });

    expect(mock.reconsider).not.toHaveBeenCalled();
    expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE suspensions'))).toBe(false);
  });

  it('still refuses someone else filing the appeal', async () => {
    const { service } = appeals();

    await expect(service.submit({ id: 6, role: 'RIDER' }, ctx, 9, { statement: 'x' })).rejects.toBeInstanceOf(ForbiddenException);
  });
});
