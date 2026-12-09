import { networkKey } from './network-key.js';

describe('networkKey', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:127.0.0.1', '127.0.0.1'],
    ['::FFFF:198.51.100.2', '198.51.100.2'],
    ['2001:db8:1234:5678:aaaa:bbbb:cccc:dddd', '2001:db8:1234:5678::/64'],
    ['2001:db8:1234:5678::1', '2001:db8:1234:5678::/64'],
    ['2001:0db8:0001::ffff', '2001:db8:1:0::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['64:ff9b:1:2::192.0.2.33', '64:ff9b:1:2::/64'],
  ])('%s counts as %s', (ip, key) => {
    expect(networkKey(ip)).toBe(key);
  });

  it('puts the addresses of one /64 together', () => {
    expect(networkKey('2001:db8:aa:bb::1')).toBe(networkKey('2001:db8:aa:bb:ffff:ffff:ffff:ffff'));
    expect(networkKey('2001:db8:aa:bb::1')).not.toBe(networkKey('2001:db8:aa:bc::1'));
  });

  it.each([null, undefined, '', 'not-an-ip', '999.1.1.1'])('has no key for %j', (ip) => {
    expect(networkKey(ip)).toBeNull();
  });
});
