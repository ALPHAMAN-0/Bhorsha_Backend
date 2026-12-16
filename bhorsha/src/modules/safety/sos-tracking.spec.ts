import { looksLikeToken, newTrackingToken, sosSmsText, tokenHash, trackingUrl } from './sos-tracking.js';

describe('SOS tracking links (R15)', () => {
  it('makes a fresh, URL-safe token each time, and keeps only its hash', () => {
    const first = newTrackingToken();
    expect(looksLikeToken(first)).toBe(true);
    expect(newTrackingToken()).not.toBe(first);
    expect(tokenHash(first)).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash(first)).toBe(tokenHash(first));
  });

  it.each(['', 'short', `${'a'.repeat(42)}/`, `${'a'.repeat(44)}`, "' OR 1=1 --"])('refuses %j as a token', (token) => {
    expect(looksLikeToken(token)).toBe(false);
  });

  it('builds the link on the public address, without a doubled slash', () => {
    expect(trackingUrl('https://api.bhorsha.com/', 'abc')).toBe('https://api.bhorsha.com/api/v1/track/abc');
  });

  it('writes a short SMS with the link and 999', () => {
    const text = sosSmsText('Nusrat', 42, 'https://x/t/abc');
    expect(text).toBe('SOS: Nusrat needs help on Bhorsha ride 42. Live location: https://x/t/abc If in danger call 999.');
    expect(sosSmsText('Nusrat', null, 'u')).not.toContain('ride');
    expect(text.length).toBeLessThanOrEqual(160);
  });
});
