import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { StartHeadingHomeDto } from './dto/start-heading-home.dto.js';
import { headsHome, toHeadingHomeView, type HeadingHomeRow } from './heading-home.js';

// Around Dhaka: 0.009 degrees of latitude is about 1 km.
const at = (lat: number, lng = 90.4) => ({ lat, lng });
const home = at(23.9);

describe('headsHome', () => {
  it('fits a ride whose drop-off is within 1 km of home', () => {
    expect(headsHome(at(23.8), at(23.895), home)).toBe(true);
    // Even a sideways trip, as long as it ends next to home.
    expect(headsHome(at(23.9, 90.5), at(23.9, 90.405), home)).toBe(true);
  });

  it('fits a ride that is mostly progress towards home', () => {
    // 5.6 km north, all of it towards home.
    expect(headsHome(at(23.78), at(23.83), home)).toBe(true);
  });

  it('refuses a ride away from home', () => {
    expect(headsHome(at(23.83), at(23.78), home)).toBe(false);
  });

  it('refuses a ride that brings the driver less than 1 km closer', () => {
    expect(headsHome(at(23.8), at(23.805), home)).toBe(false); // about 550 m
  });

  it('refuses a long ride that is mostly sideways', () => {
    // About 10 km east for about 1.1 km of progress north.
    expect(headsHome(at(23.8, 90.35), at(23.81, 90.45), home)).toBe(false);
  });
});

describe('toHeadingHomeView', () => {
  it('turns the stored numerics into numbers', () => {
    const row: HeadingHomeRow = {
      id: 3,
      driver_id: 5,
      dest_lat: '23.900000',
      dest_lng: '90.400000',
      label: 'Home',
      service_day: '2026-12-16',
      started_at: new Date(),
      expires_at: new Date(),
      ended_at: null,
      end_reason: null,
    };
    expect(toHeadingHomeView(row)).toMatchObject({ id: 3, lat: 23.9, lng: 90.4, label: 'Home' });
  });
});

describe('StartHeadingHomeDto', () => {
  it('accepts a place and trims the label', async () => {
    const dto = plainToInstance(StartHeadingHomeDto, { lat: 23.9, lng: 90.4, label: '  Home  ' });
    expect(await validate(dto)).toHaveLength(0);
    expect(dto.label).toBe('Home');
  });

  it('refuses a place off the map and a label that is too long', async () => {
    const errors = await validate(plainToInstance(StartHeadingHomeDto, { lat: 91, lng: '90', label: 'x'.repeat(41) }));
    expect(errors.map((e) => e.property).sort()).toEqual(['label', 'lat', 'lng']);
  });
});
