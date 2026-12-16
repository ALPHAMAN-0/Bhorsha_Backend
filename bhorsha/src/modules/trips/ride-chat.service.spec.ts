import type { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/guards/auth-user.js';
import { Role } from '../identity/entities/user.entity.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import { NUMBER_HIDDEN } from './chat-text.js';
import { RideChatService } from './ride-chat.service.js';

const rider: AuthUser = { id: 30, role: Role.RIDER, suspendedUntil: null };
const otherRider: AuthUser = { id: 31, role: Role.RIDER, suspendedUntil: null };
const driver: AuthUser = { id: 4, role: Role.DRIVER, suspendedUntil: null };
const otherDriver: AuthUser = { id: 5, role: Role.DRIVER, suspendedUntil: null };
const support: AuthUser = { id: 1, role: Role.SUPPORT, suspendedUntil: null };

function setup(opts: { rideStatus?: string; seatStatus?: string; seatOf?: number[] } = {}) {
  const inserted: unknown[][] = [];
  const seats = opts.seatOf ?? [30];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    const text = sql.trim();
    if (text.startsWith('SELECT r.id AS ride_id')) {
      return seats.includes(params[1] as number)
        ? [{ ride_id: 9, ride_status: opts.rideStatus ?? 'IN_PROGRESS', driver_id: 4, rider_id: params[1], seat_status: opts.seatStatus ?? 'PICKED_UP' }]
        : [];
    }
    if (text.startsWith('SELECT id, driver_id FROM rides')) return [{ id: 9, driver_id: 4 }];
    if (text.startsWith('WITH m AS')) {
      inserted.push(params);
      return [{ id: 1, ride_id: 9, rider_id: params[1], sender_id: params[2], body: params[3], masked: params[4],
        created_at: new Date(), sender_first_name: 'Nusrat' }];
    }
    if (text.startsWith('SELECT')) return [];
    throw new Error(`unexpected SQL: ${text.slice(0, 50)}`);
  });
  const chatMessage = vi.fn();
  const realtime = { chatMessage } as unknown as RealtimeService;
  return { service: new RideChatService({ query } as unknown as DataSource, realtime), inserted, chatMessage };
}

describe('RideChatService (R14)', () => {
  it('keeps the rider’s message with the phone number hidden and tells both sides', async () => {
    const { service, inserted, chatMessage } = setup();
    const view = await service.send(rider, 9, 'call me 01712345678');
    expect(view).toMatchObject({ from: 'RIDER', text: `call me ${NUMBER_HIDDEN}`, masked: true, rider_id: 30 });
    expect(inserted[0]).toEqual([9, 30, 30, `call me ${NUMBER_HIDDEN}`, true]);
    expect(chatMessage).toHaveBeenCalledWith(30, 4, expect.objectContaining({ id: 1 }));
  });

  it('lets the driver write to one rider of the ride', async () => {
    const { service } = setup();
    await expect(service.send(driver, 9, 'At the gate', 30)).resolves.toMatchObject({ from: 'DRIVER', rider_id: 30 });
  });

  it('lets staff read a thread', async () => {
    const { service } = setup();
    await expect(service.list(support, 9, 30)).resolves.toEqual([]);
  });

  it.each([
    ['a rider with no seat', otherRider, undefined, 'no seat on this ride'],
    ['a rider naming someone else', rider, 31, 'only use their own chat'],
    ['another driver', otherDriver, 30, 'Only the driver of this ride'],
    ['the driver without a rider', driver, undefined, 'rider_id is required'],
    ['the driver naming a rider with no seat', driver, 31, 'Rider 31 has no seat'],
  ])('refuses %s', async (_case, user, riderId, message) => {
    const { service } = setup();
    await expect(service.send(user, 9, 'hello', riderId)).rejects.toThrow(message);
  });

  it.each([
    ['the ride is over', { rideStatus: 'COMPLETED' }],
    ['the rider was dropped off', { seatStatus: 'DROPPED' }],
  ])('keeps the chat read-only once %s', async (_case, opts) => {
    const { service } = setup(opts);
    await expect(service.send(rider, 9, 'thanks')).rejects.toThrow('chat is closed');
    await expect(service.list(rider, 9)).resolves.toEqual([]);
  });
});
