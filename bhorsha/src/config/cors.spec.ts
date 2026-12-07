import { corsOrigins, DEFAULT_CORS_ORIGINS } from './cors.js';

describe('corsOrigins', () => {
  it('allows the local driver app when CORS_ORIGINS is not set', () => {
    expect(corsOrigins(undefined)).toEqual(DEFAULT_CORS_ORIGINS);
    expect(corsOrigins(' , ')).toEqual(DEFAULT_CORS_ORIGINS);
  });

  it('reads a comma-separated list and trims spaces', () => {
    expect(
      corsOrigins('https://driver.bhorsha.app, http://localhost:3003'),
    ).toEqual(['https://driver.bhorsha.app', 'http://localhost:3003']);
  });
});
