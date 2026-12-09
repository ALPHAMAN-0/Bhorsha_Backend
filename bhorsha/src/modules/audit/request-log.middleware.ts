import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { type RequestLogEntry, RequestLogsService } from './request-logs.service.js';

/** Render's health check calls GET /api/v1 every few seconds. It is nobody's request. */
const HEALTH_CHECK = /^\/api\/v1\/?$/;
/** Routes whose :id is a ride: /rides/:id, /rides/:id/cancel, /rides/:id/sos, ... */
const RIDE_ROUTE = /^\/api\/v1\/rides\/:id(\/|$)/;
const BOOK_ROUTE = '/api/v1/rides';
/** Before these answer there is no token: the answer names the user. */
const LOGIN_ROUTES = new Set(['/api/v1/auth/login', '/api/v1/auth/register']);
/** The status saved when the client went away before the answer (as nginx logs it). */
export const CLIENT_CLOSED = 499;
const INT_MAX = 2_147_483_647;
/** A query string inside a message, like Nest's 404 "Cannot GET /api/v1/x?phone=017...". */
const QUERY_IN_TEXT = /\?[^\s?#]*=[^\s#]*/g;
/**
 * Sent every few seconds by every online driver, and the location itself is never stored:
 * saved only when they fail. Thousands of identical rows a day would tell a case nothing.
 */
const QUIET_WHEN_OK = new Set(['PUT /api/v1/drivers/me/location']);
/** Path parts kept as they are: words (rides, cancel) and numeric IDs. */
const WORD = /^[a-z][a-z_-]{0,39}$/i;
const ID = /^\d{1,9}$/;
const PREFIX = '/api/v1';

/** Set on a request once this middleware has taken it, so it is never saved twice. */
const COUNTED = Symbol('request-log');

type LoggedRequest = Request & { requestId?: string; [COUNTED]?: true };

/**
 * Saves one row per request in request_logs, under the request's ID.
 *
 * The ID is req.requestId, the X-Request-Id header of the answer, meta.requestId of an
 * error answer (the reference code a user can quote) and request_id in audit_logs.
 * LoggerMiddleware (common/middleware, registered first by AppModule) normally gives it;
 * this middleware reuses it, and only makes one up when it runs alone (unit tests).
 *
 * When the answer has been sent, it records who called (the token's user), what (method and
 * route), about which ride, the status, the error code and message the client saw, and how
 * long it took. It never stores bodies, query strings or headers, which can hold passwords,
 * pickup PINs, tokens, phone numbers and locations: from the JSON it reads only ride IDs,
 * the user ID of a login, and the error code and message, and of the path it keeps only
 * words and numeric IDs.
 *
 * Not saved: the health check, and driver location updates that succeeded (every few
 * seconds per driver; the failed ones are saved).
 */
@Injectable()
export class RequestLogMiddleware implements NestMiddleware {
  constructor(private readonly logs: RequestLogsService) {}

  use(req: LoggedRequest, res: Response, next: NextFunction): void {
    if (req[COUNTED]) {
      next(); // already counted (the middleware is registered once, but stay safe)
      return;
    }
    req[COUNTED] = true;
    // The ID LoggerMiddleware gave, so this row, the header and the logs all match.
    const requestId = req.requestId ?? randomUUID();
    if (req.requestId === undefined) {
      req.requestId = requestId;
      res.setHeader('X-Request-Id', requestId);
    }

    const path = req.originalUrl.split('?', 1)[0];
    if ((req.method === 'GET' || req.method === 'HEAD') && HEALTH_CHECK.test(path)) {
      next();
      return;
    }

    const createdAt = new Date();
    const started = performance.now();
    // Keep a reference to the JSON answer (success envelope or error envelope) to read a
    // few fields from it once it is sent. Nest and the exception filter both answer with res.json.
    let answer: unknown;
    const sendJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      answer = body;
      return sendJson(body);
    }) as Response['json'];

    let saved = false;
    const save = (): void => {
      if (saved) {
        return;
      }
      saved = true;
      try {
        const entry = describe(req, res, answer, {
          requestId,
          createdAt,
          path,
          durationMs: performance.now() - started,
        });
        if (entry.status >= 400 || !QUIET_WHEN_OK.has(`${entry.method} ${entry.route}`)) {
          this.logs.record(entry);
        }
      } catch {
        // A log must never break the request it describes.
      }
    };
    res.once('finish', save);
    res.once('close', save); // the client went away before the answer
    next();
  }
}

interface Known {
  requestId: string;
  createdAt: Date;
  path: string;
  durationMs: number;
}

/** The request_logs row of a request whose answer was sent (or abandoned). */
export function describe(req: Request, res: Response, answer: unknown, known: Known): RequestLogEntry {
  const status = res.writableFinished ? res.statusCode : CLIENT_CLOSED;
  // An unknown address matches only Nest's catch-all ("*path"): that is no route.
  const matched: unknown = req.route?.path;
  const route = typeof matched === 'string' && matched.startsWith('/') && !matched.includes('*') ? matched : null;
  const data = isRecord(answer) && isRecord(answer.data) ? answer.data : null;
  const error = status >= 400 && isRecord(answer) && isRecord(answer.error) ? answer.error : null;
  const userId = userIdOf(req, route, status, data);
  return {
    requestId: known.requestId,
    createdAt: known.createdAt,
    userId,
    method: req.method.slice(0, 10),
    route: route === null ? null : route.slice(0, 200),
    path: safePath(known.path).slice(0, 500),
    // Anyone can put any ride's ID in a path or a body, so only a known user's request is tied
    // to a ride: a case never shows a stranger's made-up activity on its ride.
    rideId: userId === null ? null : rideIdOf(req, route, status, known.path, data),
    status: Math.min(599, Math.max(100, status)),
    durationMs: Math.min(INT_MAX, Math.max(0, Math.round(known.durationMs))),
    errorCode: textOf(error?.code, 64),
    errorMessage: textOf(typeof error?.message === 'string' ? safeMessage(error.message, known.path) : null, 300),
    ipAddress: ipOf(req.ip),
    userAgent: textOf(req.get('user-agent'), 200),
  };
}

function userIdOf(
  req: Request,
  route: string | null,
  status: number,
  data: Record<string, unknown> | null,
): number | null {
  const fromToken = positive((req as { user?: { id?: unknown } }).user?.id);
  if (fromToken !== null) {
    return fromToken;
  }
  if (route !== null && LOGIN_ROUTES.has(route) && status < 300 && data !== null && isRecord(data.user)) {
    return positive(data.user.id);
  }
  return null;
}

/**
 * The ride a request was about: the :id of a /rides/:id route, else the body (only when the
 * request succeeded, so the API accepted that ride for that user), else the answer.
 */
function rideIdOf(
  req: Request,
  route: string | null,
  status: number,
  path: string,
  data: Record<string, unknown> | null,
): number | null {
  if (route !== null && RIDE_ROUTE.test(route)) {
    // Same position in the pattern and in the path: /api/v1/rides/:id/... and /api/v1/rides/47/...
    return positive(path.split('/')[route.split('/').indexOf(':id')]);
  }
  const body: Record<string, unknown> = status < 400 && isRecord(req.body) ? req.body : {};
  const booked = route === BOOK_ROUTE && req.method === 'POST' ? positive(data?.id) : null;
  return positive(body.ride_id) ?? positive(body.rideId) ?? positive(data?.ride_id) ?? booked;
}

/** A database integer id (1 to 2^31-1) from a number or a string of digits, else null. */
function positive(value: unknown): number | null {
  const n =
    typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,10}$/.test(value) ? Number(value) : 0;
  return Number.isSafeInteger(n) && n >= 1 && n <= INT_MAX ? n : null;
}

/**
 * The path with every part that is not a word or a numeric ID replaced by ":x": a phone
 * number, a token or an email typed into an address is not kept. /api/v1/rides/47/cancel stays.
 */
export function safePath(path: string): string {
  const rest = path.startsWith(`${PREFIX}/`) ? path.slice(PREFIX.length) : path;
  const kept = rest.split('/').map((part) => (part === '' || WORD.test(part) || ID.test(part) ? part : ':x'));
  return (rest === path ? '' : PREFIX) + kept.join('/');
}

/**
 * The error message without what safePath keeps out of the path column. Nest's answer to an
 * unknown address repeats it whole: "Cannot GET /api/v1/users/01711000000?x=1".
 */
function safeMessage(message: string, path: string): string {
  const masked = safePath(path);
  return message.replaceAll(path, () => masked).replace(QUERY_IN_TEXT, '');
}

/** The client's address as the inet column takes it: no IPv6 zone ("%eth0"), else null. */
function ipOf(ip: string | undefined): string | null {
  const address = ip?.split('%', 1)[0];
  return address !== undefined && isIP(address) !== 0 ? address : null;
}

/** Text cut to its column, without NUL characters (PostgreSQL refuses them in text). */
function textOf(value: unknown, max: number): string | null {
  const text = typeof value === 'string' ? value.replaceAll('\u0000', '').slice(0, max) : '';
  return text === '' ? null : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
