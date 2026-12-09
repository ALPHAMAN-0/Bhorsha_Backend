import { BadRequestException } from '@nestjs/common';
import { EarningsController } from './earnings.controller.js';
import type { LedgerService } from './ledger.service.js';
import type { PaymentsService } from './payments.service.js';
import { toRideEarningsView } from './ride-earnings.js';

const position = { duesPaisa: 1500, earningsPaisa: 3000, netPaisa: 1500, duesLimitPaisa: 200_000, canGoOnline: true };

function setup() {
  const rideEarnings = vi.fn().mockResolvedValue({
    cancellationFeesPaisa: 6000,
    cancellationFeeCount: 2,
    cashFaresPaisa: 50_000,
    cashRideCount: 4,
    cashCommissionPaisa: 7500,
    jamProtectionPaisa: 800,
  });
  const ledger = {
    driverPosition: vi.fn().mockResolvedValue(position),
    entriesOf: vi.fn().mockResolvedValue([]),
    rideEarnings,
  } as unknown as LedgerService;
  return { controller: new EarningsController(ledger, {} as PaymentsService), rideEarnings };
}

describe('GET /drivers/me/earnings: ride earnings (S13)', () => {
  it('reports cancellation fees, cash fares and net cash earnings, labelled in Tk', async () => {
    const { controller } = setup();

    const { data } = await controller.earnings(20, { limit: 20 });

    expect(data.rideEarnings).toEqual({
      periodFrom: null,
      periodTo: null,
      cancellationFeesEarnedTk: 60,
      cancellationFeeCount: 2,
      cashFaresCollectedTk: 500,
      cashRideCount: 4,
      cashCommissionTk: 75,
      jamProtectionTk: 8,
      netCashEarningsTk: 425,
    });
    expect(data).toMatchObject({ duesTk: 15, earningsTk: 30, entries: [] });
  });

  it('counts the same period for every total, and refuses an upside-down one', async () => {
    const { controller, rideEarnings } = setup();

    const { data } = await controller.earnings(20, { limit: 20, from: '2026-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z' });

    expect(rideEarnings).toHaveBeenCalledWith(20, new Date('2026-12-01T00:00:00Z'), new Date('2027-01-01T00:00:00Z'));
    expect(data.rideEarnings).toMatchObject({ periodFrom: '2026-12-01T00:00:00Z', periodTo: '2027-01-01T00:00:00Z' });
    await expect(
      controller.earnings(20, { limit: 20, from: '2027-01-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('toRideEarningsView', () => {
  it('shows zeros for a driver with no rides', () => {
    const view = toRideEarningsView(
      { cancellationFeesPaisa: 0, cancellationFeeCount: 0, cashFaresPaisa: 0, cashRideCount: 0, cashCommissionPaisa: 0, jamProtectionPaisa: 0 },
      { from: null, to: null },
    );

    expect(view).toMatchObject({ cancellationFeesEarnedTk: 0, cashFaresCollectedTk: 0, netCashEarningsTk: 0 });
  });
});
