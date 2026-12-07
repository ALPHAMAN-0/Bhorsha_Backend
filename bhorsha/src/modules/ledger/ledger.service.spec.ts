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
    { id: number; kind: string; createdBy: number | null }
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
        const [kind, key, , , , createdBy] = params as [
          string,
          string,
          unknown,
          unknown,
          unknown,
          number | null,
        ];
        if (transfers.has(key)) return [];
        const id = transfers.size + 1;
        transfers.set(key, { id, kind, createdBy });
        return [{ id }];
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
        const transfer = transfers.get(params[0] as string);
        return transfer
          ? [{ kind: transfer.kind, created_by: transfer.createdBy }]
          : [];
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
  return { tx, transfers, entries, balance };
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
      kind: TransferKind.CASH_FARE,
      collectedBy: 7,
    });
    expect(await ledger.fareSettlement(tx, 5)).toBeNull();
  });
});
