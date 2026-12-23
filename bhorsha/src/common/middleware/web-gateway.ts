import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/**
 * The visitor's address behind the web app (WEB_GATEWAY_SECRET).
 *
 * The web app's server calls this API for its visitors, so without this they all have that server's
 * address: one visitor's wrong passwords would use up everybody's tries, and the logs would name the
 * server. The web app proves who it is with the shared secret (X-Gateway-Secret) and says which
 * visitor the call is for (X-Client-Ip). Without the right secret both headers mean nothing, because
 * anyone can send them. The secret is taken off the request, so nothing after this can log it.
 */
export function webGateway(secret: string | undefined) {
  const expected = secret ? digest(secret) : null;
  return (request: Request, _response: Response, next: NextFunction): void => {
    const given = request.headers['x-gateway-secret'];
    const visitor = request.headers['x-client-ip'];
    delete request.headers['x-gateway-secret'];
    if (
      expected !== null &&
      typeof given === 'string' &&
      typeof visitor === 'string' &&
      isIP(visitor) !== 0 &&
      timingSafeEqual(digest(given), expected)
    ) {
      // Express has `ip` as a getter on the prototype: this request gets its own.
      Object.defineProperty(request, 'ip', { value: visitor, configurable: true });
    }
    next();
  };
}
