import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { NotifyService } from '../notify/notify.service.js';
import type { TripReceipt } from './trip-receipt.js';
import { TripReceiptService } from './trip-receipt.service.js';

const dropOff: TripReceipt = {
  rideId: 14,
  riderName: 'Rahim Uddin',
  riderEmail: 'rahim@example.com',
  driverName: 'Karim Mia',
  vehicleType: 'CNG',
  regNo: 'DHAKA METRO-THA 11-2233',
  isShared: false,
  seats: 1,
  distanceM: 4250,
  farePaisa: 15250,
  pickedUpAt: new Date('2026-12-05T06:00:00Z'),
  droppedAt: new Date('2026-12-05T06:25:00Z'),
};

function setup(rows: TripReceipt[], delivered = true) {
  const query = vi.fn().mockResolvedValue(rows);
  const sendEmail = vi.fn().mockResolvedValue(delivered);
  const service = new TripReceiptService(
    { query } as unknown as DataSource,
    { sendEmail } as unknown as NotifyService,
  );
  return { service, query, sendEmail };
}

describe('TripReceiptService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('emails the receipt to the rider', async () => {
    const { service, query, sendEmail } = setup([dropOff]);

    const sent = await service.send(31);

    expect(sent).toBe(true);
    expect(query.mock.calls[0][1]).toEqual([31]);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'rahim@example.com',
        fromName: 'Bhorsha Receipts',
        subject: 'Your Bhorsha receipt for ride #14',
      }),
    );
  });

  it('sends nothing when the rider has no email', async () => {
    const { service, sendEmail } = setup([{ ...dropOff, riderEmail: null }]);

    expect(await service.send(31)).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('sends nothing when the passenger was not dropped off', async () => {
    const { service, sendEmail } = setup([]);

    expect(await service.send(31)).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('returns false when the mail server does not take the email', async () => {
    const { service } = setup([dropOff], false);

    expect(await service.send(31)).toBe(false);
  });

  it('never throws, so the drop-off still stands', async () => {
    const logError = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { service, query } = setup([dropOff]);
    query.mockRejectedValue(new Error('database down'));

    await expect(service.send(31)).resolves.toBe(false);
    expect(logError).toHaveBeenCalledOnce();
  });
});
