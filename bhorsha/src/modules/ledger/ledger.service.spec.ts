import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { Tx } from '../../common/transaction.js';
import {
  AccountKind,
  TransferKind,
  platform,
  userAccount,
} from './accounts.js';
import { LedgerService, mergeLines } from './ledger.service.js';
import {
  assertBalanced,
  cashFare,
  cashFareAcrossLegs,
  commissionOf,
  digitalFare,
  type Line,
  reversal,
  splitByWeights,
} from './postings.js';

/**
 * An in-memory ledger behind the Tx interface: accounts, transfers (unique business keys) and
 * entries, enough to run LedgerService's SQL by what each statement does.
 */
function memoryLedger() {
  const accounts: { id: number; kind: string; owner: number | null }[] = [];
  const transfers = new Map<
    string,
    { id: number; kind: string; createdBy: number | null; intentId: number | null }
  >();
  /** Seat payments the next settleFare finds, by passenger id. */
  const intents = new Map<
    number,
    { id: number; status: string; amount_paisa: number; refunded_paisa: number; settled_at?: Date }
  >();
  const entries: { transferId: number; accountId: number; amount: number }[] =
    [];
  const findAccount = (kind: string, owner: number | null | undefined) =>
    accounts.find((a) => a.kind === kind && a.owner === (owner ?? null));
  const sumOf = (accountId: number) =>
    entries
      .filter((e) => e.accountId === accountId)
      .reduce((sum, e) => sum + e.amount, 0);

  const rows = vi.fn(
    async (sql: string, params: unknown[] = []): Promise<unknown[]> => {
      if (sql.includes('INSERT INTO ledger_accounts')) {
        const [kind, owner] = params as [string, number | null];
        if (!findAccount(kind, owner))
          accounts.push({ id: accounts.length + 1, kind, owner });
        return [];
      }
      if (sql.includes('SELECT id FROM ledger_accounts')) {
        // Platform accounts are matched with "owner_user_id IS NULL" and only the kind as a parameter.
        expect(sql.includes('IS NULL')).toBe(params.length === 1);
        const account = findAccount(
          params[0] as string,
          params[1] as number | undefined,
        );
        return account ? [{ id: account.id }] : [];
      }
      if (sql.includes('INSERT INTO ledger_transfers')) {
        const [kind, key, , intentId, , createdBy] = params as [
          string,
          string,
          unknown,
          number | null,
          unknown,
          number | null,
        ];
        if (transfers.has(key)) return [];
        const id = transfers.size + 1;
        transfers.set(key, { id, kind, createdBy, intentId });
        return [{ id }];
      }
      if (sql.includes('UPDATE payment_intents SET settled_at')) {
        const intent = [...intents.values()].find((row) => row.id === params[0]);
        if (intent && !intent.settled_at) intent.settled_at = new Date();
        return [];
      }
      if (sql.includes('FROM payment_intents')) {
        const intent = intents.get(params[0] as number);
        return intent && ['PENDING', 'SUCCEEDED'].includes(intent.status)
          ? [intent]
          : [];
      }
      if (sql.includes('INSERT INTO ledger_entries')) {
        const [transferId, accountId, amount] = params as [
          number,
          number,
          number,
        ];
        entries.push({ transferId, accountId, amount });
        return [];
      }
      if (sql.includes('SELECT kind, created_by FROM ledger_transfers')) {
        return (params[0] as string[]).flatMap((key) => {
          const transfer = transfers.get(key);
          return transfer
            ? [{ kind: transfer.kind, created_by: transfer.createdBy }]
            : [];
        });
      }
      if (sql.includes('SELECT a.kind, a.owner_user_id, e.amount_paisa')) {
        const transfer = transfers.get(params[0] as string);
        return entries
          .filter((e) => e.transferId === transfer?.id)
          .map((e) => {
            const account = accounts.find((a) => a.id === e.accountId)!;
            return {
              kind: account.kind,
              owner_user_id: account.owner,
              amount_paisa: e.amount,
            };
          });
      }
      if (sql.includes('t.payment_intent_id = $1 AND e.account_id = $2')) {
        const [intentId, accountId] = params as [number, number];
        const ids = new Set(
          [...transfers.values()]
            .filter((t) => t.intentId === intentId)
            .map((t) => t.id),
        );
        const sum = entries
          .filter((e) => ids.has(e.transferId) && e.accountId === accountId)
          .reduce((total, e) => total + e.amount, 0);
        return [{ sum }];
      }
      if (sql.includes("a.kind = 'DRIVER_DUES'")) {
        const transfer = transfers.get(params[0] as string);
        const line = entries.find(
          (e) =>
            e.transferId === transfer?.id &&
            accounts.find((a) => a.id === e.accountId)?.kind === 'DRIVER_DUES',
        );
        return line ? [{ amount: line.amount }] : [];
      }
      if (sql.includes('coalesce(sum(e.amount_paisa)')) {
        const account = findAccount(
          params[0] as string,
          params[1] as number | undefined,
        );
        return [{ balance: account ? sumOf(account.id) : 0 }];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  );
  const tx = {
    rows,
    one: async (sql: string, params?: unknown[]) =>
      (await rows(sql, params))[0],
  } as unknown as Tx;
  const balance = (kind: AccountKind, owner: number | null = null) => {
    const account = findAccount(kind, owner);
    return account ? sumOf(account.id) : 0;
  };
  return { tx, transfers, entries, intents, balance };
}

function service(settings: Record<string, string> = {}) {
  const memory = memoryLedger();
  const config = {
    get: (key: string, fallback: unknown) => settings[key] ?? fallback,
  } as ConfigService;
  const dataSource = {
    query: (sql: string, params: unknown[]) => memory.tx.rows(sql, params),
  } as unknown as DataSource;
  return { ledger: new LedgerService(dataSource, config), ...memory };
}

describe('postings', () => {
  it('refuses a transfer whose lines do not sum to zero', () => {
    const lines: Line[] = [
      { account: platform(AccountKind.FARES_HELD), amountPaisa: 100 },
      { account: platform(AccountKind.PLATFORM_COMMISSION), amountPaisa: -99 },
    ];
    expect(() => assertBalanced(lines)).toThrow(/sum to zero/);
    expect(() => assertBalanced([lines[0]])).toThrow(/at least two lines/);
    expect(() =>
      assertBalanced([{ ...lines[0], amountPaisa: 1.5 }, lines[1]]),
    ).toThrow(/whole/);
  });

  it('splits a fare so commission + driver share = fare, to the paisa', () => {
    for (const fare of [1, 99, 26_037, 35_701]) {
      const commission = commissionOf(fare, 1500);
      const lines = digitalFare(commission, [
        { driverId: 7, amountPaisa: fare - commission },
      ]);
      expect(
        lines
          .filter((l) => l.amountPaisa > 0)
          .reduce((s, l) => s + l.amountPaisa, 0),
      ).toBe(fare);
      assertBalanced(lines);
    }
    expect(commissionOf(26_037, 1500)).toBe(3906);
  });

  it('records a cash fare as DRIVER_DUES -> PLATFORM_COMMISSION', () => {
    expect(cashFare(7, 3900)).toEqual([
      { account: userAccount(AccountKind.DRIVER_DUES, 7), amountPaisa: 3900 },
      {
        account: platform(AccountKind.PLATFORM_COMMISSION),
        amountPaisa: -3900,
      },
    ]);
  });

  it('shares a handed-over fare by distance, never losing a paisa', () => {
    expect(splitByWeights(1001, [1, 2])).toEqual([333, 668]);
    expect(splitByWeights(500, [0, 0])).toEqual([0, 500]);
    const lines = cashFareAcrossLegs(9, 300, [
      { driverId: 7, amountPaisa: 900 },
    ]);
    assertBalanced(lines);
    expect(lines).toContainEqual({
      account: userAccount(AccountKind.DRIVER_EARNINGS, 7),
      amountPaisa: -900,
    });
  });

  it('reverses a transfer with the opposite lines', () => {
    const lines = cashFare(7, 100);
    const undo = reversal(lines);
    expect(mergeLines([...lines, ...undo])).toEqual([]);
  });
});

describe('LedgerService', () => {
  it('settles a cash fare: the driver owes the commission', async () => {
    const { ledger, tx, balance } = service();
    const settlement = await ledger.settleFare(tx, {
      passengerId: 1,
      riderId: 3,
      farePaisa: 26_000,
      commissionBps: 1500,
      legs: [{ driverId: 7, weight: 1 }],
    });
    expect(settlement).toEqual({
      method: 'CASH',
      farePaisa: 26_000,
      commissionPaisa: 3900,
      creditUsedPaisa: 0,
      feesCollectedPaisa: 0,
      cashToCollectPaisa: 26_000,
      paidByBkashPaisa: 0,
      overpaidPaisa: 0,
    });
    expect(balance(AccountKind.DRIVER_DUES, 7)).toBe(3900);
    expect(balance(AccountKind.PLATFORM_COMMISSION)).toBe(-3900);
  });

  it('posts an event once, however often it is sent', async () => {
    const { ledger, tx, entries } = service();
    const transfer = {
      kind: TransferKind.CASH_FARE,
      businessKey: 'fare:5',
      lines: cashFare(7, 100),
    };
    expect((await ledger.post(tx, transfer)).created).toBe(true);
    expect((await ledger.post(tx, transfer)).created).toBe(false);
    expect(entries).toHaveLength(2);
  });

  it('uses ride credit and collects unpaid fees with the next cash fare', async () => {
    const { ledger, tx, balance } = service();
    await ledger.recordChange(tx, {
      passengerId: 1,
      riderId: 3,
      driverId: 7,
      amountPaisa: 4000,
      createdBy: 7,
    });
    await ledger.post(tx, {
      kind: TransferKind.CANCELLATION_FEE,
      businessKey: 'cancel-fee:2',
      lines: [
        { account: userAccount(AccountKind.RIDER_DUES, 3), amountPaisa: 3000 },
        {
          account: userAccount(AccountKind.DRIVER_EARNINGS, 8),
          amountPaisa: -3000,
        },
      ],
    });
    expect(await ledger.riderPosition(3, tx)).toEqual({
      creditPaisa: 4000,
      feesOwedPaisa: 3000,
    });

    const settlement = await ledger.settleFare(tx, {
      passengerId: 9,
      riderId: 3,
      farePaisa: 10_000,
      commissionBps: 1000,
      legs: [{ driverId: 8, weight: 1 }],
    });
    expect(settlement.cashToCollectPaisa).toBe(10_000 - 4000 + 3000);
    expect(await ledger.riderPosition(3, tx)).toEqual({
      creditPaisa: 0,
      feesOwedPaisa: 0,
    });
    // Driver 8: commission 1000 + fees 3000 collected - credit 4000 the rider used = 0 dues.
    expect(balance(AccountKind.DRIVER_DUES, 8)).toBe(0);
  });

  it('computes a driver position and the dues limit', async () => {
    const { ledger, tx } = service({ DRIVER_DUES_LIMIT_TK: '20' });
    await ledger.post(tx, {
      kind: TransferKind.CASH_FARE,
      businessKey: 'fare:1',
      lines: cashFare(7, 1500),
    });
    expect(await ledger.driverPosition(7, tx)).toMatchObject({
      duesPaisa: 1500,
      netPaisa: -1500,
      canGoOnline: true,
    });
    await ledger.post(tx, {
      kind: TransferKind.CASH_FARE,
      businessKey: 'fare:2',
      lines: cashFare(7, 600),
    });
    expect(await ledger.driverPosition(7, tx)).toMatchObject({
      duesPaisa: 2100,
      canGoOnline: false,
    });
  });

  it('records change once and remembers the amount', async () => {
    const { ledger, tx } = service();
    const change = {
      passengerId: 6,
      riderId: 3,
      driverId: 7,
      amountPaisa: 4000,
      createdBy: 7,
    };
    expect(await ledger.changeRecorded(tx, 6)).toBeNull();
    expect((await ledger.recordChange(tx, change)).created).toBe(true);
    expect(
      (await ledger.recordChange(tx, { ...change, amountPaisa: 9000 })).created,
    ).toBe(false);
    expect(await ledger.changeRecorded(tx, 6)).toBe(4000);
  });

  it('remembers how a fare was settled and which driver collected it', async () => {
    const { ledger, tx } = service();
    await ledger.settleFare(tx, {
      passengerId: 4,
      riderId: 3,
      farePaisa: 10_000,
      commissionBps: 1500,
      legs: [{ driverId: 7, weight: 1 }],
    });
    expect(await ledger.fareSettlement(tx, 4)).toEqual({
      cash: true,
      bkash: false,
      collectedBy: 7,
    });
    expect(await ledger.fareSettlement(tx, 5)).toEqual({
      cash: false,
      bkash: false,
      collectedBy: null,
    });
  });
});

describe('LedgerService.seatPayments', () => {
  it('reads back what paid each seat besides cash; a seat without a transfer was paid in cash alone', async () => {
    const query = vi.fn().mockResolvedValue([
      { passengerId: 6, kind: 'DIGITAL_FARE', amountPaisa: 4000 },
      { passengerId: 6, kind: 'CREDIT_USED', amountPaisa: 1500 },
      { passengerId: 6, kind: 'FEES_COLLECTED', amountPaisa: 2000 },
    ]);
    const ledger = new LedgerService(
      { query } as unknown as DataSource,
      { get: (_key: string, fallback: unknown) => fallback } as unknown as ConfigService,
    );

    const payments = await ledger.seatPayments([6, 7]);

    expect(payments.get(6)).toEqual({ paidByBkashPaisa: 4000, creditUsedPaisa: 1500, feesCollectedPaisa: 2000 });
    expect(payments.get(7)).toEqual({ paidByBkashPaisa: 0, creditUsedPaisa: 0, feesCollectedPaisa: 0 });
    expect((await ledger.seatPayments([])).size).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe('LedgerService: bKash payments', () => {
  const fare = {
    passengerId: 4,
    riderId: 3,
    farePaisa: 10_000,
    commissionBps: 1500,
    legs: [{ driverId: 7, weight: 1 }],
  };
  const seatPayment = (amountPaisa: number) => ({
    id: 21,
    purpose: 'RIDE_FARE',
    payerUserId: 3,
    ridePassengerId: 4,
    amountPaisa,
  });

  it('holds a paid fare, then shares it out at drop-off: no cash, no dues', async () => {
    const { ledger, tx, balance, intents } = service();
    await ledger.recordPayment(tx, seatPayment(10_000));
    expect(balance(AccountKind.GATEWAY_CLEARING)).toBe(10_000);
    expect(balance(AccountKind.FARES_HELD)).toBe(-10_000);
    expect(await ledger.heldFor(tx, 21)).toBe(10_000);

    intents.set(4, { id: 21, status: 'SUCCEEDED', amount_paisa: 10_000, refunded_paisa: 0 });
    const settlement = await ledger.settleFare(tx, fare);
    expect(settlement).toMatchObject({
      method: 'BKASH',
      paidByBkashPaisa: 10_000,
      commissionPaisa: 1500,
      cashToCollectPaisa: 0,
      overpaidPaisa: 0,
    });
    expect(balance(AccountKind.FARES_HELD)).toBe(0);
    expect(balance(AccountKind.DRIVER_EARNINGS, 7)).toBe(-8500);
    expect(balance(AccountKind.DRIVER_DUES, 7)).toBe(0);
    expect(await ledger.heldFor(tx, 21)).toBe(0);
    expect(await ledger.fareSettlement(tx, 4)).toEqual({ cash: false, bkash: true, collectedBy: 7 });
  });

  it('takes the rest in cash when part of the payment was refunded before the drop-off', async () => {
    const { ledger, tx, intents } = service();
    await ledger.recordPayment(tx, seatPayment(10_000));
    intents.set(4, { id: 21, status: 'SUCCEEDED', amount_paisa: 10_000, refunded_paisa: 4000 });
    const settlement = await ledger.settleFare(tx, fare);
    expect(settlement).toMatchObject({
      method: 'BKASH_AND_CASH',
      paidByBkashPaisa: 6000,
      cashToCollectPaisa: 4000,
      commissionPaisa: 900 + 600,
    });
  });

  it('ignores a payment that has not gone through yet: the driver collects cash', async () => {
    const { ledger, tx, intents } = service();
    intents.set(4, { id: 21, status: 'PENDING', amount_paisa: 10_000, refunded_paisa: 0 });
    expect(await ledger.settleFare(tx, fare)).toMatchObject({ method: 'CASH', cashToCollectPaisa: 10_000 });
    // The payment knows the fare is settled: if it goes through now, it is refunded.
    expect(intents.get(4)!.settled_at).toBeInstanceOf(Date);
  });

  it('marks the payment settled even when a cash fare posts nothing (no commission)', async () => {
    const { ledger, tx, intents } = service();
    intents.set(4, { id: 21, status: 'PENDING', amount_paisa: 10_000, refunded_paisa: 0 });
    const settlement = await ledger.settleFare(tx, { ...fare, commissionBps: 0 });
    expect(settlement).toMatchObject({ method: 'CASH', commissionPaisa: 0, cashToCollectPaisa: 10_000 });
    expect(intents.get(4)!.settled_at).toBeInstanceOf(Date);
  });

  it('reports what was paid above a fare that came down', async () => {
    const { ledger, tx, intents } = service();
    await ledger.recordPayment(tx, seatPayment(12_000));
    intents.set(4, { id: 21, status: 'SUCCEEDED', amount_paisa: 12_000, refunded_paisa: 0 });
    expect(await ledger.settleFare(tx, fare)).toMatchObject({ method: 'BKASH', overpaidPaisa: 2000 });
    expect(await ledger.heldFor(tx, 21)).toBe(2000);
  });

  it('refunds from the held fare before the drop-off', async () => {
    const { ledger, tx } = service();
    await ledger.recordPayment(tx, seatPayment(10_000));
    expect(await ledger.refundOwedLines(tx, seatPayment(10_000), 3000)).toEqual([
      { account: platform(AccountKind.FARES_HELD), amountPaisa: 3000 },
      { account: platform(AccountKind.REFUNDS_PAYABLE), amountPaisa: -3000 },
    ]);
  });

  it('refunds after the drop-off from the commission and the driver, in the fare\'s proportions', async () => {
    const { ledger, tx, intents } = service();
    await ledger.recordPayment(tx, seatPayment(10_000));
    intents.set(4, { id: 21, status: 'SUCCEEDED', amount_paisa: 10_000, refunded_paisa: 0 });
    await ledger.settleFare(tx, fare);
    const lines = await ledger.refundOwedLines(tx, seatPayment(10_000), 2000);
    assertBalanced(lines);
    expect(lines).toEqual(
      expect.arrayContaining([
        { account: platform(AccountKind.PLATFORM_COMMISSION), amountPaisa: 300 },
        { account: userAccount(AccountKind.DRIVER_EARNINGS, 7), amountPaisa: 1700 },
        { account: platform(AccountKind.REFUNDS_PAYABLE), amountPaisa: -2000 },
      ]),
    );
  });

  it('refunds what is still held first, then from the shares', async () => {
    const { ledger, tx, intents } = service();
    await ledger.recordPayment(tx, seatPayment(12_000));
    intents.set(4, { id: 21, status: 'SUCCEEDED', amount_paisa: 12_000, refunded_paisa: 0 });
    await ledger.settleFare(tx, fare); // 2000 above the fare stays held
    const lines = await ledger.refundOwedLines(tx, seatPayment(12_000), 4000);
    assertBalanced(lines);
    expect(lines).toEqual(
      expect.arrayContaining([
        { account: platform(AccountKind.FARES_HELD), amountPaisa: 2000 },
        { account: platform(AccountKind.PLATFORM_COMMISSION), amountPaisa: 300 },
        { account: userAccount(AccountKind.DRIVER_EARNINGS, 7), amountPaisa: 1700 },
      ]),
    );
  });

  it('lowers a driver\'s dues when they pay, and raises them again on a refund', async () => {
    const { ledger, tx, balance } = service();
    const dues = { id: 30, purpose: 'DRIVER_DUES', payerUserId: 7, ridePassengerId: null, amountPaisa: 5000 };
    await ledger.recordPayment(tx, dues);
    expect(balance(AccountKind.DRIVER_DUES, 7)).toBe(-5000);
    expect(balance(AccountKind.GATEWAY_CLEARING)).toBe(5000);
    expect((await ledger.recordPayment(tx, dues)).created).toBe(false);
    expect(await ledger.refundOwedLines(tx, dues, 5000)).toEqual([
      { account: userAccount(AccountKind.DRIVER_DUES, 7), amountPaisa: 5000 },
      { account: platform(AccountKind.REFUNDS_PAYABLE), amountPaisa: -5000 },
    ]);
  });
});

describe('LedgerService.postCancellationFee (S13)', () => {
  const fee = { passengerId: 4, riderId: 3, driverId: 7, feePaisa: 3000 };
  const payment = (amountPaisa: number) => ({
    id: 21,
    purpose: 'RIDE_FARE',
    payerUserId: 3,
    ridePassengerId: 4,
    amountPaisa,
  });

  it('makes a cash seat owe the fee as rider dues, owed to the driver', async () => {
    const { ledger, tx, balance, transfers } = service();

    const posted = await ledger.postCancellationFee(tx, fee);

    expect(posted).toEqual({ created: true, fromHeldPaisa: 0, fromDuesPaisa: 3000 });
    expect(balance(AccountKind.RIDER_DUES, 3)).toBe(3000); // the rider owes it
    expect(balance(AccountKind.DRIVER_EARNINGS, 7)).toBe(-3000); // the platform owes the driver
    expect(transfers.get('cancel-fee:4')).toMatchObject({ kind: TransferKind.CANCELLATION_FEE });
  });

  it('takes the fee from a bKash payment still held, and marks the payment settled', async () => {
    const { ledger, tx, balance, intents } = service();
    intents.set(4, { id: 21, status: 'SUCCEEDED', amount_paisa: 10_000, refunded_paisa: 0 });
    await ledger.recordPayment(tx, payment(10_000));

    const posted = await ledger.postCancellationFee(tx, fee);

    expect(posted).toEqual({ created: true, fromHeldPaisa: 3000, fromDuesPaisa: 0 });
    expect(balance(AccountKind.FARES_HELD)).toBe(-7000); // what is left is the refund
    expect(balance(AccountKind.DRIVER_EARNINGS, 7)).toBe(-3000);
    expect(balance(AccountKind.RIDER_DUES, 3)).toBe(0);
    expect(intents.get(4)!.settled_at).toBeInstanceOf(Date);
    expect(await ledger.heldFor(tx, 21)).toBe(7000); // refundHeldFare gives back exactly this
  });

  it('takes the rest as dues when the payment holds less than the fee', async () => {
    const { ledger, tx, balance, intents } = service();
    intents.set(4, { id: 21, status: 'SUCCEEDED', amount_paisa: 1000, refunded_paisa: 0 });
    await ledger.recordPayment(tx, payment(1000));

    const posted = await ledger.postCancellationFee(tx, fee);

    expect(posted).toEqual({ created: true, fromHeldPaisa: 1000, fromDuesPaisa: 2000 });
    expect(balance(AccountKind.FARES_HELD)).toBe(0);
    expect(balance(AccountKind.RIDER_DUES, 3)).toBe(2000);
    expect(balance(AccountKind.DRIVER_EARNINGS, 7)).toBe(-3000);
  });

  it('posts a seat\'s fee once, however often it is sent', async () => {
    const { ledger, tx, balance } = service();

    await ledger.postCancellationFee(tx, fee);
    const again = await ledger.postCancellationFee(tx, fee);

    expect(again.created).toBe(false);
    expect(balance(AccountKind.RIDER_DUES, 3)).toBe(3000);
    expect(balance(AccountKind.DRIVER_EARNINGS, 7)).toBe(-3000);
  });

  it("is collected with the rider's next cash fare, as the rider's unpaid fees", async () => {
    const { ledger, tx, balance } = service();
    await ledger.postCancellationFee(tx, fee);

    const settlement = await ledger.settleFare(tx, {
      passengerId: 9,
      riderId: 3,
      farePaisa: 10_000,
      commissionBps: 1500,
      legs: [{ driverId: 8, weight: 1 }],
    });

    expect(settlement.feesCollectedPaisa).toBe(3000);
    expect(settlement.cashToCollectPaisa).toBe(13_000);
    expect(balance(AccountKind.RIDER_DUES, 3)).toBe(0);
  });
});
