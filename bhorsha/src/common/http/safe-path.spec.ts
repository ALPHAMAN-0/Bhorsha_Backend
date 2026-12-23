import { safePath, safeUrl } from './safe-path.js';

describe('safePath', () => {
  it('keeps words and numeric IDs', () => {
    expect(safePath('/api/v1/rides/47/passengers/3/pickup')).toBe('/api/v1/rides/47/passengers/3/pickup');
    expect(safePath('/api/v1/join-requests/9/accept')).toBe('/api/v1/join-requests/9/accept');
  });

  it('masks what could be a value someone typed, or a secret', () => {
    expect(safePath('/api/v1/users/01711000000')).toBe('/api/v1/users/:x');
    expect(safePath('/api/v1/users/%2B8801711000000/profile')).toBe('/api/v1/users/:x/profile');
    expect(safePath('/api/v1/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOjN9.c2ln')).toBe('/api/v1/:x');
    expect(safePath('/api/v1/find/nusrat@example.com')).toBe('/api/v1/find/:x');
  });

  it.each(['a'.repeat(43), `-${'Z'.repeat(42)}`, `9${'_'.repeat(42)}`])('masks the secret of a tracking link: %s', (token) => {
    expect(safePath(`/api/v1/track/${token}`)).toBe('/api/v1/track/:x');
  });

  it('drops the query string of an address', () => {
    expect(safeUrl('/api/v1/rides/quote?pickup_lat=23.75&phone=01711000000')).toBe('/api/v1/rides/quote');
  });
});
