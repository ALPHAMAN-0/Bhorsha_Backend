import type { QueryRunner } from 'typeorm';
import { SosDriver1796630024000 } from './1796630024000-SosDriver.js';

describe('SosDriver migration', () => {
  const run = async (direction: 'up' | 'down') => {
    const query = vi.fn().mockResolvedValue(undefined);
    await new SosDriver1796630024000()[direction]({ query } as unknown as QueryRunner);
    return query.mock.calls.map(([sql]) => String(sql)).join('\n');
  };

  it('keeps the driver and the vehicle of the moment, and fills in the alerts there already are', async () => {
    const sql = await run('up');
    expect(sql).toContain('CONSTRAINT fk_sos_events_driver FOREIGN KEY (driver_id)');
    expect(sql).toContain('CONSTRAINT fk_sos_events_vehicle FOREIGN KEY (vehicle_id)');
    expect(sql).toContain('SET driver_id = r.driver_id, vehicle_id = r.vehicle_id');
  });

  it('down drops the two columns', async () => {
    expect(await run('down')).toContain('DROP COLUMN IF EXISTS driver_id');
  });
});
