import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { paisaToTk } from '../../common/money.js';

interface BalanceRow {
  kind: string;
  owner_user_id: number | null;
  balance_paisa: number | string;
}

interface TransferRow {
  id: number;
  kind: string;
  business_key: string;
  ride_passenger_id: number | null;
  payment_intent_id: number | null;
  memo: string | null;
  created_by: number | null;
  created_at: Date;
  lines: { account: string; ownerUserId: number | null; amountPaisa: number }[];
}

/** Read-only reports on the books for Admin and Support. */
@Injectable()
export class LedgerReportsService {
  constructor(private readonly dataSource: DataSource) {}

  async accounts() {
    const rows: BalanceRow[] = await this.dataSource.query(
      `SELECT kind, NULL::int AS owner_user_id, sum(balance_paisa)::bigint AS balance_paisa
         FROM ledger_balances GROUP BY kind ORDER BY kind`,
    );
    const total = rows.reduce((sum, row) => sum + Number(row.balance_paisa), 0);
    return {
      accounts: rows.map((row) => ({
        kind: row.kind,
        balanceTk: paisaToTk(row.balance_paisa),
      })),
      /** Always 0 when the books balance. */
      totalTk: paisaToTk(total),
    };
  }

  /**
   * Money events, newest first. Pages on the transfer id (one index range), then reads the
   * lines of that page only. One row more than asked tells whether there is a next page.
   */
  async transfers(cursor: number | null, limit: number) {
    const rows: TransferRow[] = await this.dataSource.query(
      `SELECT t.id, t.kind, t.business_key, t.ride_passenger_id, t.payment_intent_id, t.memo,
              t.created_by, t.created_at, l.lines
         FROM (SELECT * FROM ledger_transfers
                WHERE ($1::bigint IS NULL OR id < $1)
                ORDER BY id DESC
                LIMIT $2) t
        CROSS JOIN LATERAL (
              SELECT json_agg(json_build_object('account', a.kind, 'ownerUserId', a.owner_user_id,
                                                'amountPaisa', e.amount_paisa) ORDER BY e.id) AS lines
                FROM ledger_entries e
                JOIN ledger_accounts a ON a.id = e.account_id
               WHERE e.transfer_id = t.id) l
        ORDER BY t.id DESC`,
      [cursor, limit + 1],
    );
    const page = rows.slice(0, limit);
    const data = page.map((row) => ({
      id: row.id,
      kind: row.kind,
      businessKey: row.business_key,
      ridePassengerId: row.ride_passenger_id,
      paymentIntentId: row.payment_intent_id,
      memo: row.memo,
      createdBy: row.created_by,
      createdAt: row.created_at,
      lines: (row.lines ?? []).map((line) => ({
        account: line.account,
        ownerUserId: line.ownerUserId,
        amountTk: paisaToTk(line.amountPaisa),
      })),
    }));
    return {
      data,
      meta: {
        limit,
        nextCursor: rows.length > limit ? page[page.length - 1].id : null,
      },
    };
  }

  async check() {
    const unbalanced: { id: number; sum: string; lines: number }[] =
      await this.dataSource.query(
        `SELECT t.id, coalesce(sum(e.amount_paisa), 0)::text AS sum, count(e.id)::int AS lines
         FROM ledger_transfers t
         LEFT JOIN ledger_entries e ON e.transfer_id = t.id
        GROUP BY t.id
       HAVING coalesce(sum(e.amount_paisa), 0) <> 0 OR count(e.id) < 2`,
      );
    const [{ transfers }]: { transfers: number }[] =
      await this.dataSource.query(
        'SELECT count(*)::int AS transfers FROM ledger_transfers',
      );
    return {
      transfersChecked: transfers,
      balanced: unbalanced.length === 0,
      unbalanced: unbalanced.map((row) => ({
        id: row.id,
        sumTk: paisaToTk(row.sum),
        lines: row.lines,
      })),
    };
  }
}
