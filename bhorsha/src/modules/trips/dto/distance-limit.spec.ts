import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateJoinRequestDto } from '../../sharing/dto/create-join-request.dto.js';
import { CreateRideDto } from './create-ride.dto.js';
import { QuoteQueryDto } from './quote-query.dto.js';

const ride = { origin_lat: 23.75, origin_lng: 90.39, dest_lat: 23.8, dest_lng: 90.42 };
const join = { route_offer_id: 2, pickup_lat: 23.78, pickup_lng: 90.4, dropoff_lat: 23.79, dropoff_lng: 90.41 };

const errorsOf = async <T extends object>(cls: new () => T, plain: object) =>
  (await validate(plainToInstance(cls, plain))).flatMap((e) => Object.keys(e.constraints ?? {}));

describe('distance_km has an upper bound (100 km, Dhaka city scope)', () => {
  it.each([100, 99.9, 0.5])('accepts %s km on a booking, a join request and a quote', async (km) => {
    expect(await errorsOf(CreateRideDto, { ...ride, distance_km: km })).toEqual([]);
    expect(await errorsOf(CreateJoinRequestDto, { ...join, distance_km: km })).toEqual([]);
    expect(await errorsOf(QuoteQueryDto, { distance_km: String(km) })).toEqual([]);
  });

  it.each([100.1, 1e9, 5000])('refuses %s km', async (km) => {
    expect(await errorsOf(CreateRideDto, { ...ride, distance_km: km })).toContain('max');
    expect(await errorsOf(CreateJoinRequestDto, { ...join, distance_km: km })).toContain('max');
    expect(await errorsOf(QuoteQueryDto, { distance_km: String(km) })).toContain('max');
  });

  it('still refuses a missing minimum and a non-number', async () => {
    expect(await errorsOf(CreateRideDto, { ...ride, distance_km: 0.1 })).toContain('min');
    expect(await errorsOf(QuoteQueryDto, { distance_km: 'far' })).toContain('isNumber');
  });
});
