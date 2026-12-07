import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DataSource, type QueryRunner } from 'typeorm';

/**
 * The ledger's guarantees live in the database (migration 1796630002000), so they are tested
 * against it, not through the API: a transfer must balance at commit, entries are append-only,
 * and a transfer's lines can only be added in the transaction that created it.
 *
 * Needs a migrated database: DB_PORT=5434 pnpm test:e2e on a throwaway one. It leaves one
 * balanced 1-paisa transfer behind (needed to test the append-only rules).
 */
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const db = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  username: process.env.DB_USER,
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME,
  ssl: process.env.DB_SSL === 'true',
});

/** Runs work in one transaction and commits it (the deferred balance check runs at commit). */
async function inTransaction(
  work: (runner: QueryRunner) => Promise<void>,
): Promise<void> {
  const runner = db.createQueryRunner();
  await runner.connect();
  await runner.startTransaction();
  try {
    await work(runner);
    await runner.commitTransaction();
  } catch (error) {
    if (runner.isTransactionActive) {
      await runner.rollbackTransaction();
    }
    throw error;
  } finally {
    await runner.release();
  }
}

/** The SQLSTATE of a failed query or commit. */
async function sqlState(
  promise: Promise<unknown>,
): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    const failed = error as { code?: string; driverError?: { code?: string } };
    return failed.driverError?.code ?? failed.code;
  }
}

let fares: number;
let commission: number;

async function newTransfer(runner: QueryRunner): Promise<number> {
  const [row] = (await runner.query(
    `INSERT INTO ledger_transfers (kind, business_key, memo) VALUES ('REVERSAL', $1, 'ledger guard e2e test')
     RETURNING id`,
    [`guard-test:${randomUUID()}`],
  )) as { id: number }[];
  return row.id;
}

async function line(
  runner: QueryRunner,
  transferId: number,
  accountId: number,
  amount: number,
) {
  await runner.query(
    'INSERT INTO ledger_entries (transfer_id, account_id, amount_paisa) VALUES ($1, $2, $3)',
    [transferId, accountId, amount],
  );
}

beforeAll(async () => {
  await db.initialize();
  const accounts = (await db.query(
    `SELECT id, kind FROM ledger_accounts WHERE kind IN ('FARES_HELD', 'PLATFORM_COMMISSION') AND owner_user_id IS NULL`,
  )) as { id: number; kind: string }[];
  fares = accounts.find((a) => a.kind === 'FARES_HELD')!.id;
  commission = accounts.find((a) => a.kind === 'PLATFORM_COMMISSION')!.id;
});

afterAll(async () => {
  await db.destroy();
});

describe('Ledger guards in the database (e2e)', () => {
  it('refuses at commit a transfer whose lines do not sum to zero, as an internal error (500)', async () => {
    const state = await sqlState(
      inTransaction(async (runner) => {
        const id = await newTransfer(runner);
        await line(runner, id, fares, 100);
        await line(runner, id, commission, -99);
      }),
    );
    expect(state).toBe('XX000');
  });

  it('refuses a transfer with one line, or none', async () => {
    expect(
      await sqlState(
        inTransaction(async (runner) => void (await newTransfer(runner))),
      ),
    ).toBe('XX000');
    expect(
      await sqlState(
        inTransaction(async (runner) => {
          await line(runner, await newTransfer(runner), fares, 5);
        }),
      ),
    ).toBe('XX000');
  });

  it('keeps a committed transfer as it is: no update, delete, truncate or extra lines', async () => {
    let id = 0;
    await inTransaction(async (runner) => {
      id = await newTransfer(runner);
      await line(runner, id, fares, 1);
      await line(runner, id, commission, -1);
    });

    expect(
      await sqlState(
        db.query(
          'UPDATE ledger_entries SET amount_paisa = 2 WHERE transfer_id = $1',
          [id],
        ),
      ),
    ).toBe('42501');
    expect(
      await sqlState(
        db.query('DELETE FROM ledger_entries WHERE transfer_id = $1', [id]),
      ),
    ).toBe('42501');
    expect(
      await sqlState(
        db.query("UPDATE ledger_transfers SET memo = 'changed' WHERE id = $1", [
          id,
        ]),
      ),
    ).toBe('42501');
    expect(await sqlState(db.query('TRUNCATE ledger_entries'))).toBe('42501');
    // A balanced pair added later would pass the sum check: the same-transaction rule stops it.
    expect(
      await sqlState(
        inTransaction(async (runner) => {
          await line(runner, id, fares, 500);
          await line(runner, id, commission, -500);
        }),
      ),
    ).toBe('42501');

    const [sum] = (await db.query(
      'SELECT sum(amount_paisa)::int AS total, count(*)::int AS lines FROM ledger_entries WHERE transfer_id = $1',
      [id],
    )) as { total: number; lines: number }[];
    expect(sum).toEqual({ total: 0, lines: 2 });
  });
});
