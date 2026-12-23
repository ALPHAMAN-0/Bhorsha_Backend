import type { Request, Response } from 'express';
import { webGateway } from './web-gateway.js';

const SECRET = 's'.repeat(40);
const VISITOR = '203.0.113.7';
const SERVER = '10.0.0.1';

/** Runs the middleware on a request whose `ip` is a getter on the prototype, as in Express. */
function pass(secret: string | undefined, headers: Record<string, string | string[]>) {
  const proto = {
    get ip() {
      return SERVER;
    },
  };
  const request = Object.assign(Object.create(proto), { headers: { ...headers } }) as Request;
  const next = vi.fn();
  webGateway(secret)(request, {} as Response, next);
  expect(next).toHaveBeenCalledExactlyOnceWith();
  return request;
}

describe('webGateway', () => {
  it('takes the visitor address from the web app, and takes the secret off the request', () => {
    const request = pass(SECRET, { 'x-gateway-secret': SECRET, 'x-client-ip': VISITOR });

    expect(request.ip).toBe(VISITOR);
    expect(request.headers).not.toHaveProperty('x-gateway-secret');
  });

  it('accepts an IPv6 visitor', () => {
    expect(pass(SECRET, { 'x-gateway-secret': SECRET, 'x-client-ip': '2001:db8::7' }).ip).toBe('2001:db8::7');
  });

  it.each([
    ['a wrong secret', SECRET, { 'x-gateway-secret': 'guess', 'x-client-ip': VISITOR }],
    ['no secret in the call', SECRET, { 'x-client-ip': VISITOR }],
    ['no secret on this API', undefined, { 'x-gateway-secret': SECRET, 'x-client-ip': VISITOR }],
    ['an empty secret on both sides', '', { 'x-gateway-secret': '', 'x-client-ip': VISITOR }],
    ['something that is not an address', SECRET, { 'x-gateway-secret': SECRET, 'x-client-ip': 'localhost' }],
    ['two addresses', SECRET, { 'x-gateway-secret': SECRET, 'x-client-ip': `${VISITOR}, 198.51.100.1` }],
    ['no address', SECRET, { 'x-gateway-secret': SECRET }],
  ])('keeps the address of the connection with %s', (_case, secret, headers) => {
    const request = pass(secret, headers as Record<string, string>);

    expect(request.ip).toBe(SERVER);
    expect(request.headers).not.toHaveProperty('x-gateway-secret');
  });
});
