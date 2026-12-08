import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateZoneRuleDto } from './create-zone-rule.dto.js';
import { UpdateZoneRuleDto } from './update-zone-rule.dto.js';

const create = { kind: 'DEEP_WATER', center_lat: 23.78, center_lng: 90.41, radius_m: 100, reason: 'Waterlogged' };
const messages = async <T extends object>(cls: new () => T, plain: object) =>
  (await validate(plainToInstance(cls, plain))).flatMap((e) => Object.values(e.constraints ?? {}));

describe('zone rule times must carry an explicit offset', () => {
  it.each(['2026-12-08T04:00:00Z', '2026-12-08T10:00:00+06:00', '2026-12-08T04:00:00.500-00:00', '2026-12-08T04:00Z'])(
    'accepts %s',
    async (at) => {
      expect(await messages(CreateZoneRuleDto, { ...create, starts_at: at, ends_at: at })).toEqual([]);
      expect(await messages(UpdateZoneRuleDto, { starts_at: at, ends_at: at })).toEqual([]);
    },
  );

  it.each(['2026-12-08T04:00:00', '2026-12-08T04:00:00.000', '2026-12-08', 'tomorrow'])('refuses %s', async (at) => {
    const expected = expect.arrayContaining([expect.stringContaining('must include a UTC offset')]);
    expect(await messages(CreateZoneRuleDto, { ...create, starts_at: at })).toEqual(expected);
    expect(await messages(CreateZoneRuleDto, { ...create, ends_at: at })).toEqual(expected);
    expect(await messages(UpdateZoneRuleDto, { starts_at: at })).toEqual(expected);
    expect(await messages(UpdateZoneRuleDto, { ends_at: at })).toEqual(expected);
  });
});
