import { VehicleType } from '../fleet/vehicle-type.js';
import { MAX_SURGE, surgeLabel, surgeMultiplier, SurgeService } from './surge.service.js';

describe('surgeMultiplier', () => {
  it('is 1.0 with no open requests', () => {
    expect(surgeMultiplier(0, 0)).toBe(1);
    expect(surgeMultiplier(0, 5)).toBe(1);
  });

  it('is 1.0 while there is at most one request per driver', () => {
    expect(surgeMultiplier(3, 3)).toBe(1);
    expect(surgeMultiplier(1, 0)).toBe(1);
    expect(surgeMultiplier(2, 4)).toBe(1);
  });

  it('adds the step for each extra request per driver', () => {
    expect(surgeMultiplier(2, 1)).toBe(1.25);
    expect(surgeMultiplier(3, 2, 0.5)).toBe(1.25);
  });

  it('is never above 1.5, however big the demand', () => {
    expect(surgeMultiplier(100, 1)).toBe(MAX_SURGE);
    expect(surgeMultiplier(1_000_000, 0, 1)).toBe(1.5);
    expect(surgeMultiplier(4, 1)).toBe(1.5); // 1.75 before the clamp
  });

  it('is 1.0 for a step of 0 or less, and for bad input', () => {
    expect(surgeMultiplier(10, 1, 0)).toBe(1);
    expect(surgeMultiplier(10, 1, -1)).toBe(1);
    expect(surgeMultiplier(Number.NaN, 1)).toBe(1);
  });
});

describe('surgeLabel', () => {
  it('is null at 1.0', () => {
    expect(surgeLabel(1)).toBeNull();
  });

  it('tells the rider the multiplier', () => {
    expect(surgeLabel(1.25)).toBe('High demand: fares are 1.25x right now');
  });

  it('says so at the cap', () => {
    expect(surgeLabel(1.5)).toContain('1.5x');
    expect(surgeLabel(1.5)).toContain('the most we ever charge');
  });
});

describe('SurgeService', () => {
  function setup(settings: Record<string, string>, counts = { openRequests: 6, onlineDrivers: 2 }) {
    const dataSource = { query: vi.fn().mockResolvedValue([counts]) };
    const config = { get: (key: string, fallback: unknown) => settings[key] ?? fallback };
    return { service: new SurgeService(dataSource as never, config as never), dataSource };
  }

  it('is off by default: 1.0 and the database is not asked', async () => {
    const { service, dataSource } = setup({});
    expect(await service.surgeFor(VehicleType.CAR)).toMatchObject({ multiplier: 1, label: null });
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('is off when SURGE_ENABLED=false, whatever the demand', async () => {
    const { service, dataSource } = setup({ SURGE_ENABLED: 'false' });
    expect((await service.surgeFor(VehicleType.CAR)).multiplier).toBe(1);
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('counts requests and drivers near the pickup when on', async () => {
    const { service, dataSource } = setup({ SURGE_ENABLED: 'true' });
    const surge = await service.surgeFor(VehicleType.CAR, { lat: 23.75, lng: 90.39 });
    // 6 requests for 2 drivers: 3 per driver, 1 + 2 x 0.25 = 1.5
    expect(surge).toMatchObject({ multiplier: 1.5, openRequests: 6, onlineDrivers: 2 });
    expect(surge.label).toContain('1.5x');
    expect(dataSource.query.mock.calls[0][1]).toEqual([VehicleType.CAR, 23.75, 90.39, '10 minutes', 3]);
  });

  it('narrows drivers and requests with a bounding box on lat/lng before the haversine', async () => {
    const { service, dataSource } = setup({ SURGE_ENABLED: 'true' });
    await service.surgeFor(VehicleType.CAR, { lat: 23.75, lng: 90.39 });

    const sql: string = dataSource.query.mock.calls[0][0];
    for (const column of ['d.last_lat', 'd.last_lng', 'p.pickup_lat', 'p.pickup_lng']) {
      const box = sql.indexOf(`${column} BETWEEN`);
      expect(box, `${column} bounding box`).toBeGreaterThan(-1);
      // The box comes first in the AND chain, so it filters before the trig runs.
      expect(box).toBeLessThan(sql.indexOf('asin', box));
    }
    expect(sql).toContain('cos(radians(pt.lat))');
  });

  it('counts the whole city when no pickup is given', async () => {
    const { service, dataSource } = setup({ SURGE_ENABLED: 'true' });
    await service.surgeFor(VehicleType.CNG);
    expect(dataSource.query.mock.calls[0][1].slice(0, 3)).toEqual([VehicleType.CNG, null, null]);
  });

  it('stays at 1.0 when drivers can serve the demand', async () => {
    const { service } = setup({ SURGE_ENABLED: 'true' }, { openRequests: 2, onlineDrivers: 5 });
    expect(await service.surgeFor(VehicleType.CAR)).toMatchObject({ multiplier: 1, label: null });
  });

  it('never goes above 1.5 even with a large SURGE_STEP', async () => {
    const { service } = setup({ SURGE_ENABLED: 'true', SURGE_STEP: '1' }, { openRequests: 50, onlineDrivers: 1 });
    expect((await service.surgeFor(VehicleType.CAR)).multiplier).toBe(1.5);
  });
});
