import { isIPv4, isIPv6 } from 'node:net';

/**
 * The network a request came from, for the per-network login and code limits: an IPv4 address as
 * it is, an IPv6 address as its /64 (one home or phone gets a whole /64, so counting single IPv6
 * addresses would let a client walk past the limits). IPv4-mapped IPv6 (::ffff:1.2.3.4) counts as
 * the IPv4 address. Null when there is no usable address.
 */
export function networkKey(ip: string | null | undefined): string | null {
  if (!ip) {
    return null;
  }
  const address = ip.split('%')[0]; // a zone id (fe80::1%eth0) is not part of the address
  if (isIPv4(address)) {
    return address;
  }
  if (!isIPv6(address)) {
    return null;
  }
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (mapped) {
    return mapped[1];
  }
  const groups = (part: string) =>
    part === '' ? [] : part.split(':').flatMap((group) => (group.includes('.') ? ['0', '0'] : [group]));
  const [head, tail] = address.split('::');
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  const all = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right];
  return `${all
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(':')}::/64`;
}
