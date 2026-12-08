import { BadRequestException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { AuditContext, AuditLogsService } from '../audit/audit-logs.service.js';
import type { RequestLogsService } from '../audit/request-logs.service.js';
import type { Principal } from '../../common/guards/support-auth.js';
import { CasesService } from './cases.service.js';

const officer: Principal = { id: 2, role: 'SUPPORT' };
const ctx: AuditContext = { userId: 2, requestId: 'r-1' };
/** User 5 is an active support officer; every other id is a rider, a driver or deactivated. */
const ACTIVE_OFFICER = 5;

function setup(assignedTo: number | null = null) {
  const query = vi.fn((sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM support_cases WHERE id=$1 FOR UPDATE')) {
      return [{ id: 112, status: 'OPEN', assigned_to: assignedTo, resolution: null }];
    }
    if (sql.includes('FROM users WHERE id = $1')) {
      return params[0] === ACTIVE_OFFICER ? [{ id: ACTIVE_OFFICER }] : [];
    }
    if (sql.includes('UPDATE support_cases')) {
      return [[{ id: 112, status: params[2], assigned_to: params[1], amount_claimed_paisa: null }], 1];
    }
    return [];
  });
  const db = { transaction: (work: (m: { query: typeof query }) => unknown) => work({ query }) };
  const service = new CasesService(
    db as unknown as DataSource,
    { record: vi.fn() } as unknown as AuditLogsService,
    {} as RequestLogsService,
  );
  const ran = (part: string) => query.mock.calls.some(([sql]) => sql.includes(part));
  return { service, ran };
}

describe('CasesService.update', () => {
  it('assigns a case to an active support officer', async () => {
    const { service } = setup();

    const view = await service.update(officer, ctx, 112, {
      assignedTo: ACTIVE_OFFICER,
      status: 'UNDER_REVIEW',
    });

    expect(view).toMatchObject({ assigned_to: ACTIVE_OFFICER, status: 'UNDER_REVIEW' });
  });

  it('refuses to assign a case to a rider, a driver or a deactivated account', async () => {
    const { service, ran } = setup();

    await expect(service.update(officer, ctx, 112, { assignedTo: 12 })).rejects.toThrow(
      new BadRequestException('assignedTo must be an active support officer or admin'),
    );
    expect(ran('UPDATE support_cases')).toBe(false);
  });

  it('keeps the current assignee sent back unchanged, as when assignedTo is left out', async () => {
    // Officer 9 has since left; the client sends the whole form back with a new status.
    const { service, ran } = setup(9);

    const view = await service.update(officer, ctx, 112, { assignedTo: 9, status: 'UNDER_REVIEW' });

    expect(view).toMatchObject({ assigned_to: 9, status: 'UNDER_REVIEW' });
    expect(ran('FROM users')).toBe(false);
  });

  it('refuses an id that is not a whole number before looking it up', async () => {
    const { service, ran } = setup();

    await expect(service.update(officer, ctx, 112, { assignedTo: true })).rejects.toThrow(
      BadRequestException,
    );
    expect(ran('FROM users')).toBe(false);
  });
});
