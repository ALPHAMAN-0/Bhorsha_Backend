import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import type { Tx } from '../../common/transaction.js';
import { Role } from '../identity/entities/user.entity.js';
import { WomenOnlyService } from './women-only.service.js';

const rider: AuthUser = { id: 30, role: Role.RIDER, suspendedUntil: null };
const driver: AuthUser = { id: 4, role: Role.DRIVER, suspendedUntil: null };

function setup(enabled: string | undefined, gender: string | null = 'FEMALE') {
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith('UPDATE users SET gender')) return [[{ gender: params[1] }], 1];
    return [{ gender }];
  });
  const config = { get: (_key: string, fallback?: string) => enabled ?? fallback } as unknown as ConfigService;
  const tx = { one: vi.fn(async () => ({ gender })) } as unknown as Tx;
  return { service: new WomenOnlyService({ query } as unknown as DataSource, config), query, tx };
}

describe('WomenOnlyService (R16)', () => {
  it('is off unless switched on, and then collects nothing', async () => {
    const { service, query } = setup(undefined);
    expect(service.enabled).toBe(false);
    await expect(service.setGender(rider, 'FEMALE')).rejects.toBeInstanceOf(BadRequestException);
    expect(query).not.toHaveBeenCalled();
    await expect(service.view(rider)).resolves.toMatchObject({ women_only_sharing: { available: false, eligible: false } });
  });

  it('lets a rider say she is a woman, and makes her eligible', async () => {
    const { service, query } = setup('true');
    await expect(service.setGender(rider, 'FEMALE')).resolves.toEqual({
      gender: 'FEMALE',
      women_only_sharing: { available: true, eligible: true },
    });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('UPDATE users SET gender'), [30, 'FEMALE']);
    await expect(service.setGender(rider, null)).resolves.toMatchObject({ gender: null, women_only_sharing: { eligible: false } });
  });

  it('is a rider-only choice', async () => {
    await expect(setup('true').service.setGender(driver, 'FEMALE')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    ['switched off', undefined, true, 'FEMALE', BadRequestException, 'not available yet'],
    ['a solo ride', 'true', false, 'FEMALE', BadRequestException, 'needs is_shared'],
    ['a rider who is not a woman', 'true', true, 'MALE', ForbiddenException, 'for women'],
    ['a rider who said nothing', 'true', true, null, ForbiddenException, 'for women'],
  ])('refuses a women-only booking: %s', async (_case, enabled, shared, gender, type, message) => {
    const { service, tx } = setup(enabled, gender);
    const booking = service.assertCanBook(tx, 30, shared);
    await expect(booking).rejects.toBeInstanceOf(type);
    await expect(booking).rejects.toThrow(message);
  });

  it('books, and joins, for a woman', async () => {
    const { service, tx } = setup('true', 'FEMALE');
    await expect(service.assertCanBook(tx, 30, true)).resolves.toBeUndefined();
    await expect(service.assertMayJoin(30)).resolves.toBeUndefined();
    await expect(setup('true', 'OTHER').service.assertMayJoin(31)).rejects.toThrow('for women only');
  });
});
