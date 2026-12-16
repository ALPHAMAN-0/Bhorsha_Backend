import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { LedgerService } from '../ledger/ledger.service.js';
import type { LocationService } from '../realtime/location.service.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import { DispatchService } from './dispatch.service.js';
import { DispatchSettings } from './dispatch-settings.js';

interface Attempt {
  id: number;
  rideId: number;
  driverId: number;
  round: number;
  sequence: number;
  mode: string;
  status: string;
  expired: boolean;
}

/**
 * A small fake of the database: it answers the dispatch queries the way the SQL does, over a
 * ride, its attempts and a list of drivers near the pickup, so the engine's decisions can be
 * followed without Postgres (the e2e specs run the real SQL).
 */
function world(
  opts: {
    drivers?: Record<number, number>;
    env?: Record<string, string>;
    blocked?: number[];
    /** Drivers with "heading home" on (R8): driverId -> where they are going. */
    home?: Record<number, { lat: string; lng: string }>;
  } = {},
) {
  const drivers = opts.drivers ?? { 1: 0.5, 2: 0.8, 3: 1.1, 4: 1.4, 5: 1.7, 6: 2, 7: 2.4 }; // driverId -> km
  const ride = { id: 10, status: 'REQUESTED', vehicleType: 'CAR', dispatchStatus: 'SEARCHING', round: 1, ageSeconds: 1 };
  const attempts: Attempt[] = [];
  const reserved = new Set<number>(); // drivers holding an open offer of another ride
  let nextId = 1;
  const inserted: unknown[][] = [];

  const open = (a: Attempt) => a.status === 'OFFERED' && !a.expired;
  const rowsOf = (sql: string, p: unknown[]): unknown[] => {
    if (sql.includes('r.dispatch_status = \'SEARCHING\'')) {
      const stuck = ride.dispatchStatus === 'SEARCHING' && ride.status === 'REQUESTED' && !attempts.some(open);
      return stuck && !(p[0] as number[]).includes(ride.id) ? [{ ...ride }] : [];
    }
    if (sql.includes('FROM rides') && sql.includes('FOR UPDATE')) {
      return [{ ...ride }];
    }
    if (sql.includes("SET status = 'EXPIRED'\n WHERE ride_id")) {
      return attempts
        .filter((a) => a.rideId === p[0] && a.status === 'OFFERED' && a.expired)
        .map((a) => ((a.status = 'EXPIRED'), { offerId: a.id, driverId: a.driverId, rideId: a.rideId }));
    }
    if (sql.includes("SET status = 'EXPIRED'\n WHERE driver_id")) {
      return [];
    }
    if (sql.includes('FROM dispatch_attempts\n WHERE ride_id = $1 AND round = $2')) {
      return attempts
        .filter((a) => a.round === p[1])
        .map((a) => ({ driverId: a.driverId, mode: a.mode, status: a.status, open: open(a) }));
    }
    if (sql.includes("status = 'ACCEPTED'") && sql.includes('SELECT DISTINCT')) {
      return attempts.filter((a) => a.status === 'ACCEPTED').map((a) => ({ driverId: a.driverId }));
    }
    if (sql.includes('FROM ride_passengers') && sql.includes('pickup_lat')) {
      return [{ lat: '23.78', lng: '90.4', dropLat: '23.83', dropLng: '90.4' }]; // about 5.6 km north
    }
    if (sql.includes('FROM driver_profiles dp')) {
      const [ids, , excluded] = p as [number[], string, number[]];
      return ids
        .filter((id) => !excluded.includes(id) && !(opts.blocked ?? []).includes(id))
        .map((driverId) => ({
          driverId, idleSince: new Date('2026-12-08T08:00:00Z'), rating: 4.5, reserved: reserved.has(driverId),
          homeLat: opts.home?.[driverId]?.lat ?? null, homeLng: opts.home?.[driverId]?.lng ?? null,
        }));
    }
    if (sql.includes('INSERT INTO dispatch_attempts')) {
      inserted.push(p);
      const driverId = p[1] as number;
      if (attempts.some((a) => a.driverId === driverId && open(a)) || reserved.has(driverId)) {
        return []; // the one-open-offer-per-driver index
      }
      const a: Attempt = {
        id: nextId++, rideId: p[0] as number, driverId, round: p[2] as number, sequence: p[3] as number,
        mode: p[4] as string, status: 'OFFERED', expired: false,
      };
      attempts.push(a);
      return [{ id: a.id }];
    }
    if (sql.includes("SET status = 'WITHDRAWN'")) {
      return attempts
        .filter((a) => a.rideId === p[0] && a.status === 'OFFERED' && a.driverId !== p[1])
        .map((a) => ((a.status = 'WITHDRAWN'), { offerId: a.id, driverId: a.driverId, rideId: a.rideId }));
    }
    if (sql.includes('UPDATE rides SET dispatch_status = $2')) {
      ride.dispatchStatus = p[1] as string;
      return [];
    }
    if (sql.includes("SET status = 'DECLINED'")) {
      const a = attempts.find((x) => x.id === p[0] && open(x));
      if (a) {
        a.status = 'DECLINED';
      }
      return a ? [{ id: a.id }] : [];
    }
    if (sql.includes("SET dispatch_status = 'SEARCHING'")) {
      ride.dispatchStatus = 'SEARCHING';
      ride.round += 1;
      return [{ round: ride.round }];
    }
    if (sql.includes("SET dispatch_status = 'CANCELLED'") || sql.includes("SET dispatch_status = 'ASSIGNED'")) {
      ride.dispatchStatus = sql.includes('CANCELLED') ? 'CANCELLED' : 'ASSIGNED';
      return [];
    }
    if (sql.includes('FROM dispatch_attempts\n        WHERE ride_id = $1 AND driver_id = $2')) {
      const a = attempts.find((x) => x.rideId === p[0] && x.driverId === p[1] && open(x));
      return a ? [{ id: a.id }] : [];
    }
    if (sql.includes("SET status = 'ACCEPTED'")) {
      attempts.find((a) => a.id === p[0])!.status = 'ACCEPTED';
      return [];
    }
    if (sql.includes('SELECT rider_id')) {
      return [{ riderId: 77 }];
    }
    if (sql.includes('FROM dispatch_attempts WHERE id = $1')) {
      const a = attempts.find((x) => x.id === p[0]);
      return a ? [{ rideId: a.rideId, driverId: a.driverId }] : [];
    }
    if (sql.includes('FROM dispatch_attempts a') && sql.includes('= ANY ($1::bigint[])')) {
      return (p[0] as number[]).map((id) => {
        const a = attempts.find((x) => x.id === id)!;
        return {
          offerId: a.id, rideId: a.rideId, driverId: a.driverId, round: a.round, sequence: a.sequence, mode: a.mode,
          priority: false, expiresAt: new Date(), secondsLeft: 12, pickupDistanceM: 500, etaSeconds: 90,
          vehicleType: 'CAR', isShared: false, seatsFree: 0, dropLat: '23.79', dropLng: '90.41', tripDistanceM: 5000,
          farePaisa: 15000, predictedMinutes: '15',
        };
      });
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
  };

  const query = vi.fn((sql: string, params: unknown[] = [], structured?: boolean) => {
    const rows = rowsOf(sql, params);
    return structured ? { records: rows } : rows;
  });
  const runner = {
    connect: vi.fn(), startTransaction: vi.fn(), commitTransaction: vi.fn(), rollbackTransaction: vi.fn(),
    release: vi.fn(), query,
  };
  const dataSource = { createQueryRunner: () => runner, query: (sql: string, p: unknown[]) => query(sql, p) };
  const nearbyDrivers = vi.fn(async (_type: string, _lat: number, _lng: number, radiusKm: number, limit: number) =>
    Object.entries(drivers)
      .map(([id, km]) => ({ driverId: Number(id), distanceKm: km }))
      .filter((d) => d.distanceKm <= radiusKm)
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, limit),
  );
  const realtime = { offerToDriver: vi.fn(), offerWithdrawn: vi.fn(), rideChanged: vi.fn() };
  const driverPosition = vi.fn(async (_driverId: number) => ({ canGoOnline: true }));
  const service = new DispatchService(
    dataSource as unknown as DataSource,
    new DispatchSettings({ get: (key: string) => opts.env?.[key] } as unknown as ConfigService),
    { nearbyDrivers } as unknown as LocationService,
    { driverPosition } as unknown as LedgerService,
    realtime as unknown as RealtimeService,
  );
  const status = () => attempts.map((a) => `${a.mode[0]}${a.sequence}:d${a.driverId}:${a.status}`);
  /** The open offers have run out (as the clock would). */
  const expireOpen = () => attempts.filter(open).forEach((a) => (a.expired = true));
  return { service, ride, attempts, reserved, inserted, nearbyDrivers, realtime, driverPosition, status, expireOpen, query };
}

describe('DispatchService: the sequence and the wave', () => {
  it('offers to the nearest driver first and pushes the offer to them', async () => {
    const w = world();
    await w.service.advance(10);
    expect(w.status()).toEqual(['S1:d1:OFFERED']);
    expect(w.realtime.offerToDriver).toHaveBeenCalledTimes(1);
    expect(w.realtime.offerToDriver).toHaveBeenCalledWith(1, expect.objectContaining({ rideId: 10, sequence: 1 }));
  });

  it('keeps the offer to the first driver open until it is answered or ends: no second offer', async () => {
    const w = world();
    await w.service.advance(10);
    await w.service.advance(10);
    expect(w.status()).toEqual(['S1:d1:OFFERED']);
  });

  it('a decline moves on to the next driver at once', async () => {
    const w = world();
    await w.service.advance(10);
    const result = await w.service.decline(1, 1);
    expect(result).toEqual({ offerId: 1, rideId: 10, status: 'DECLINED' });
    expect(w.status()).toEqual(['S1:d1:DECLINED', 'S2:d2:OFFERED']);
    expect(w.realtime.offerToDriver).toHaveBeenLastCalledWith(2, expect.objectContaining({ sequence: 2 }));
  });

  it('an offer that ran out is closed by the job, which asks the next driver and tells the first', async () => {
    const w = world();
    await w.service.advance(10);
    w.expireOpen();
    expect(await w.service.tick()).toBe(1);
    expect(w.status()).toEqual(['S1:d1:EXPIRED', 'S2:d2:OFFERED']);
    expect(w.realtime.offerWithdrawn).toHaveBeenCalledWith(1, { offerId: 1, driverId: 1, rideId: 10, reason: 'EXPIRED' });
  });

  it('after 3 sequential offers (declined or expired) it offers to the next 3 together', async () => {
    const w = world();
    await w.service.advance(10);
    await w.service.decline(1, 1);
    w.expireOpen();
    await w.service.tick();
    await w.service.decline(3, 3);
    expect(w.status()).toEqual([
      'S1:d1:DECLINED', 'S2:d2:EXPIRED', 'S3:d3:DECLINED',
      'W4:d4:OFFERED', 'W5:d5:OFFERED', 'W6:d6:OFFERED',
    ]);
    expect(w.realtime.offerToDriver).toHaveBeenCalledTimes(6);
  });

  it('declines inside the wave do not start anything new; when all three are closed it gives up', async () => {
    const w = world();
    await w.service.advance(10);
    for (const id of [1, 2, 3]) {
      await w.service.decline(id, id);
    }
    await w.service.decline(5, 5);
    await w.service.decline(6, 6);
    expect(w.ride.dispatchStatus).toBe('SEARCHING');
    expect(w.status().filter((s) => s.startsWith('W'))).toHaveLength(3);
    w.expireOpen();
    await w.service.tick();
    expect(w.ride.dispatchStatus).toBe('NO_DRIVERS'); // driver 7 is never asked: one wave only
    expect(w.status().some((s) => s.includes('d7'))).toBe(false);
    expect(w.realtime.rideChanged).toHaveBeenCalledWith(10);
  });

  it('a wave of fewer drivers than asked still goes out', async () => {
    const w = world({ drivers: { 1: 0.5, 2: 0.8, 3: 1.1, 4: 1.4 } });
    await w.service.advance(10);
    for (const id of [1, 2, 3]) {
      await w.service.decline(id, id);
    }
    expect(w.status().filter((s) => s.startsWith('W'))).toEqual(['W4:d4:OFFERED']);
  });

  it('never offers the ride twice to the same driver in a run', async () => {
    const w = world({ drivers: { 1: 0.5, 2: 0.8 } });
    await w.service.advance(10);
    await w.service.decline(1, 1);
    await w.service.decline(2, 2);
    expect(w.ride.dispatchStatus).toBe('NO_DRIVERS');
    expect(w.status()).toEqual(['S1:d1:DECLINED', 'S2:d2:DECLINED']);
  });

  it('a decline of an offer that is not open, or not yours, is refused', async () => {
    const w = world();
    await w.service.advance(10);
    await expect(w.service.decline(2, 1)).rejects.toBeInstanceOf(NotFoundException); // someone else's
    await expect(w.service.decline(1, 99)).rejects.toBeInstanceOf(NotFoundException);
    await w.service.decline(1, 1);
    await expect(w.service.decline(1, 1)).rejects.toBeInstanceOf(ConflictException); // already answered
  });
});

describe('DispatchService: no drivers, retry, give up', () => {
  it('ends in NO_DRIVERS at once when nobody is near, and tells the rider the ride changed', async () => {
    const w = world({ drivers: {} });
    await w.service.advance(10);
    expect(w.ride.dispatchStatus).toBe('NO_DRIVERS');
    expect(w.realtime.rideChanged).toHaveBeenCalledWith(10);
    expect(w.realtime.offerToDriver).not.toHaveBeenCalled();
  });

  it('does not touch a ride that is not searching or not REQUESTED any more', async () => {
    const w = world();
    w.ride.dispatchStatus = 'ASSIGNED';
    await w.service.advance(10);
    w.ride.dispatchStatus = 'SEARCHING';
    w.ride.status = 'ACCEPTED';
    await w.service.advance(10);
    expect(w.status()).toEqual([]);
  });

  it('retry starts a new round that offers to the nearest driver again, from the rider only', async () => {
    const w = world({ drivers: { 1: 0.5 } });
    await w.service.advance(10);
    await w.service.decline(1, 1);
    expect(w.ride.dispatchStatus).toBe('NO_DRIVERS');

    await expect(w.service.retry(5, 10)).rejects.toBeInstanceOf(ForbiddenException);
    expect(await w.service.retry(77, 10)).toEqual({ rideId: 10, dispatchStatus: 'SEARCHING', round: 2 });
    expect(w.status()).toEqual(['S1:d1:DECLINED', 'S1:d1:OFFERED']);
    expect(w.attempts[1].round).toBe(2);
    await expect(w.service.retry(77, 10)).rejects.toBeInstanceOf(ConflictException); // searching: nothing to retry
  });

  it('retry is refused when dispatch is off', async () => {
    const w = world({ env: { DISPATCH_ENABLED: 'false' } });
    await expect(w.service.retry(77, 10)).rejects.toBeInstanceOf(ConflictException);
  });

  it('gives up on a run that has lasted far longer than its offers can', async () => {
    const w = world();
    w.ride.ageSeconds = 100_000;
    await w.service.advance(10);
    expect(w.ride.dispatchStatus).toBe('NO_DRIVERS');
    expect(w.status()).toEqual([]);
  });

  it('stays searching, and tries again next beat, when every candidate was just reserved by another ride', async () => {
    const w = world({ drivers: { 1: 0.5 } });
    w.reserved.add(1); // the filter saw the driver free, the index says otherwise
    const eligible = vi.spyOn(w.service, 'findCandidates').mockResolvedValue({
      candidates: [{ driverId: 1, distanceM: 500, etaSeconds: 90, idleSince: new Date(), rating: null }],
      reservedInRange: 0,
    });
    await w.service.advance(10);
    expect(eligible).toHaveBeenCalled();
    expect(w.ride.dispatchStatus).toBe('SEARCHING');
    expect(w.status()).toEqual([]);
  });
});

describe('DispatchService: drivers in range who are only briefly reserved', () => {
  it('stays SEARCHING while every driver in range holds another ride\'s offer', async () => {
    const w = world({ drivers: { 1: 0.5, 2: 0.9 } });
    w.reserved.add(1);
    w.reserved.add(2);
    await w.service.advance(10);
    expect(w.ride.dispatchStatus).toBe('SEARCHING');
    expect(w.status()).toEqual([]);
    w.reserved.delete(2); // the other offer ended: the next beat offers
    await w.service.advance(10);
    expect(w.status()).toEqual(['S1:d2:OFFERED']);
  });

  it('gives up with NO_DRIVERS once the run is out of time, reserved drivers or not', async () => {
    const w = world({ drivers: { 1: 0.5 } });
    w.reserved.add(1);
    w.ride.ageSeconds = 100_000;
    await w.service.advance(10);
    expect(w.ride.dispatchStatus).toBe('NO_DRIVERS');
  });

  it('gives up at once when nobody suitable is in range (reserved drivers who are not eligible do not count)', async () => {
    const w = world({ drivers: { 1: 0.5 }, blocked: [1] });
    w.reserved.add(1);
    await w.service.advance(10);
    expect(w.ride.dispatchStatus).toBe('NO_DRIVERS');
  });
});

describe('DispatchService: the dues check and the clock', () => {
  it('checks dues on the transaction itself, never on a second pool connection', async () => {
    const w = world({ drivers: { 1: 0.5, 2: 0.9 } });
    await w.service.advance(10);
    expect(w.driverPosition).toHaveBeenCalled();
    for (const call of w.driverPosition.mock.calls as unknown[][]) {
      expect(call[1]).toBeDefined();
    }
  });

  it('compares offer expiry against the real clock, not the transaction start', async () => {
    const w = world();
    await w.service.advance(10);
    await w.service.claimOffer({ one: async () => ({ id: 1 }) } as never, 10, 1);
    const sqls = w.query.mock.calls.map((c) => String(c[0]));
    expect(sqls.filter((q) => q.includes('expires_at'))).not.toHaveLength(0);
    for (const q of sqls.filter((x) => /expires_at\s*(>|<=)\s*now\(\)/.test(x))) {
      throw new Error(`transaction-start clock in: ${q}`);
    }
  });

  it('claim and decline use clock_timestamp()', async () => {
    const w = world();
    await w.service.advance(10);
    let claimSql = '';
    await w.service.claimOffer({ one: async (sql: string) => ((claimSql = sql), { id: 1 }) } as never, 10, 1);
    expect(claimSql).toContain('expires_at > clock_timestamp()');
    await w.service.decline(1, 1);
    const decline = w.query.mock.calls.map((c) => String(c[0])).find((q) => q.includes("SET status = 'DECLINED'"))!;
    expect(decline).toContain('expires_at > clock_timestamp()');
  });
});

describe('DispatchService: candidates', () => {
  it('asks the store within 3 km, widens to 5 km with fewer than 5 eligible drivers', async () => {
    const w = world({ drivers: { 1: 0.5, 2: 1, 3: 4 } }); // 2 within 3 km, 3 within 5 km
    await w.service.advance(10);
    expect(w.nearbyDrivers.mock.calls.map((c) => [c[3], c[4]])).toEqual([[3, 15], [5, 15]]);
    expect(w.status()).toEqual(['S1:d1:OFFERED']);
  });

  it('does not widen when 5 or more eligible drivers are within 3 km', async () => {
    const w2 = world({ drivers: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 } });
    await w2.service.advance(10);
    expect(w2.nearbyDrivers).toHaveBeenCalledTimes(1);
  });

  it('uses the straight-line ETA at the pickup speed, and offers to the shortest ETA first', async () => {
    const w = world({ drivers: { 1: 2.0, 2: 0.4 }, env: { PICKUP_ETA_SPEED_KMH: '36' } });
    await w.service.advance(10);
    expect(w.status()).toEqual(['S1:d2:OFFERED']);
    // [ride, driver, round, sequence, mode, distanceM, etaSeconds, offerSeconds]
    expect(w.inserted[0]).toEqual([10, 2, 1, 1, 'SEQUENTIAL', 400, 40, 12]);
  });

  it('leaves out a driver above the dues limit', async () => {
    const w = world({ drivers: { 1: 0.5, 2: 0.9 } });
    w.driverPosition.mockImplementation(async (id: number) => ({ canGoOnline: id !== 1 }));
    await w.service.advance(10);
    expect(w.status()).toEqual(['S1:d2:OFFERED']);
  });

  it('leaves out drivers the filters refuse (not verified or online, suspended, busy, reserved)', async () => {
    const w = world({ drivers: { 1: 0.5, 2: 0.9, 3: 1.2 }, blocked: [1, 2] });
    await w.service.advance(10);
    expect(w.status()).toEqual(['S1:d3:OFFERED']);
    const w2 = world({ drivers: { 1: 0.5, 2: 0.9 } });
    w2.reserved.add(1);
    await w2.service.advance(10);
    expect(w2.status()).toEqual(['S1:d2:OFFERED']);
  });

  it('never offers the ride again to the driver who accepted it and then cancelled', async () => {
    const w = world({ drivers: { 1: 0.5, 2: 0.9 } });
    w.attempts.push({ id: 50, rideId: 10, driverId: 1, round: 1, sequence: 1, mode: 'SEQUENTIAL', status: 'ACCEPTED', expired: false });
    w.ride.round = 2; // the re-dispatch run
    await w.service.advance(10);
    expect(w.status()).toEqual(['S1:d1:ACCEPTED', 'S1:d2:OFFERED']);
  });
});

describe('DispatchService: accept', () => {
  const tx = (w: ReturnType<typeof world>) => ({
    rows: async (sql: string, p: unknown[] = []) => (w.query(sql, p, true) as { records: unknown[] }).records,
    one: async (sql: string, p: unknown[] = []) => ((w.query(sql, p, true) as { records: unknown[] }).records[0]),
  });

  it('only a driver holding an open offer may accept', async () => {
    const w = world();
    await w.service.advance(10);
    await expect(w.service.claimOffer(tx(w) as never, 10, 2)).rejects.toBeInstanceOf(ConflictException);
    expect(await w.service.claimOffer(tx(w) as never, 10, 1)).toBe(1);
    w.expireOpen();
    await expect(w.service.claimOffer(tx(w) as never, 10, 1)).rejects.toBeInstanceOf(ConflictException); // ran out
  });

  it('the first accept in a wave wins and withdraws the other wave offers', async () => {
    const w = world();
    await w.service.advance(10);
    for (const id of [1, 2, 3]) {
      await w.service.decline(id, id);
    }
    const winner = await w.service.claimOffer(tx(w) as never, 10, 5);
    const withdrawn = await w.service.markAccepted(tx(w) as never, 10, 5, winner);
    expect(withdrawn.map((o) => o.driverId).sort((a, b) => a - b)).toEqual([4, 6]);
    expect(withdrawn.every((o) => o.reason === 'TAKEN')).toBe(true);
    expect(w.status().filter((s) => s.startsWith('W'))).toEqual(['W4:d4:WITHDRAWN', 'W5:d5:ACCEPTED', 'W6:d6:WITHDRAWN']);
    expect(w.ride.dispatchStatus).toBe('ASSIGNED');
    w.service.notifyWithdrawn(withdrawn);
    expect(w.realtime.offerWithdrawn).toHaveBeenCalledWith(4, expect.objectContaining({ reason: 'TAKEN', rideId: 10 }));
  });
});

describe('DispatchService: cancelled searches', () => {
  it('closeRun withdraws the open offers and marks the search CANCELLED', async () => {
    const w = world();
    await w.service.advance(10);
    const tx = {
      rows: async (sql: string, p: unknown[] = []) => (w.query(sql, p, true) as { records: unknown[] }).records,
    };
    const closed = await w.service.closeRun(tx as never, 10);
    expect(closed).toEqual([{ offerId: 1, driverId: 1, rideId: 10, reason: 'CANCELLED' }]);
    expect(w.ride.dispatchStatus).toBe('CANCELLED');
    expect(w.status()).toEqual(['S1:d1:WITHDRAWN']);
  });
});

describe('DispatchService: the job', () => {
  it('advances each stuck ride once per run and reports how many', async () => {
    const w = world();
    expect(await w.service.tick()).toBe(1);
    expect(w.status()).toEqual(['S1:d1:OFFERED']);
    expect(await w.service.tick()).toBe(0); // an open offer: nothing to do
  });

  it('survives a failing step: the job logs it, the next beat tries again', async () => {
    const w = world();
    w.nearbyDrivers.mockRejectedValueOnce(new Error('redis down'));
    await expect(w.service.advanceSoon(10)).resolves.toBeUndefined();
    await w.service.advanceSoon(10);
    expect(w.status()).toEqual(['S1:d1:OFFERED']);
  });
});

describe('DispatchService: off (DISPATCH_ENABLED=false)', () => {
  it('reports itself off, so trips keep the pull model', () => {
    expect(world({ env: { DISPATCH_ENABLED: 'false' } }).service.enabled).toBe(false);
    expect(world().service.enabled).toBe(true);
  });
});

describe('DispatchService: heading home (R8)', () => {
  it('skips a driver heading home when the ride goes the other way', async () => {
    // Driver 1 is going south; the ride goes north, so driver 2 gets the offer.
    const w = world({ drivers: { 1: 0.5, 2: 0.9 }, home: { 1: { lat: '23.70', lng: '90.40' } } });
    await w.service.advance(10);
    expect(w.status()).toEqual(['S1:d2:OFFERED']);
  });

  it('offers to a driver heading home when the ride takes them there', async () => {
    const w = world({ drivers: { 1: 0.5, 2: 0.9 }, home: { 1: { lat: '23.835', lng: '90.40' } } });
    await w.service.advance(10);
    expect(w.status()).toEqual(['S1:d1:OFFERED']);
  });
});
