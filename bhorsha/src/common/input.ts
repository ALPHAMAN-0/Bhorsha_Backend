import { BadRequestException, ParseIntPipe } from '@nestjs/common';
import { MAX_TK, tkToPaisa } from './money.js';
/**
 * A positive whole-number id from a JSON body (a number) or a query string (digits only).
 * Number() alone would also take true, [7], '1e3', '0x1F' and ' 7 ' as ids.
 */
export function positiveId(value: unknown, field = 'id'): number {
  const n =
    typeof value === 'number' ? value
    : typeof value === 'string' && /^\d+$/.test(value) ? Number(value)
    : Number.NaN;
  if (!Number.isSafeInteger(n) || n <= 0) throw new BadRequestException(`${field} must be a positive integer`);
  return n;
}
export function nonempty(value: unknown, field: string, max = 4000): string {
  if (typeof value !== 'string' || value.trim().length < 1 || value.length > max) {
    throw new BadRequestException(`${field} must be 1-${max} characters`);
  }
  return value.trim();
}
export function optionalId(value: unknown, field: string): number | null {
  return value === undefined || value === null ? null : positiveId(value, field);
}
export function oneOf<T extends string>(value: unknown, values: readonly T[], field: string): T {
  if (!values.includes(value as T)) throw new BadRequestException(`${field} must be one of ${values.join(', ')}`);
  return value as T;
}
export function limitOf(value: unknown, maximum = 100): number {
  if (value === undefined) return 20;
  const n = positiveId(value, 'limit');
  if (n > maximum) throw new BadRequestException(`limit must be at most ${maximum}`);
  return n;
}
/** Reads a Tk amount (up to 2 decimals) from the request and returns it as paisa for the bigint column. */
export function tkAsPaisa(value: unknown, field = 'amountClaimedTk'): string | null {
  if (value === undefined || value === null) return null;
  // Above 0, as ck_support_cases_amount_claimed requires.
  if (!(typeof value === 'string' || typeof value === 'number') || !/^\d+(\.\d{1,2})?$/.test(String(value)) || Number(value) <= 0 || Number(value) > MAX_TK) {
    throw new BadRequestException(`${field} must be a Tk amount above 0 with at most 2 decimals`);
  }
  return String(tkToPaisa(Number(value)));
}
/**
 * The JSON body of an endpoint that takes a plain object instead of a DTO (the support endpoints).
 * The global ValidationPipe can't check those, so this does what it does for DTOs: a missing body
 * counts as {} (Express 5 leaves req.body undefined), and a field the endpoint doesn't take is a 400.
 */
export function jsonBody(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  const value = body ?? {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('The request body must be a JSON object');
  }
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extra.length > 0) {
    throw new BadRequestException(`Unknown field ${extra.join(', ')}: send only ${allowed.join(', ')}`);
  }
  return value as Record<string, unknown>;
}
export function futureDate(value: unknown, field = 'expiresAt'): Date {
  const date = parseIsoDate(value)?.date;
  if (!date || date.getTime() <= Date.now()) throw new BadRequestException(`${field} must be a future ISO date`);
  return date;
}

/** 2026-12-01, or 2026-12-01T10:30, with seconds, a fraction and Z or an offset if given. */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const DAY_MS = 24 * 60 * 60_000;

/**
 * An ISO date or date-time, and whether it was a date alone (a UTC day, as JavaScript reads it).
 * Null for what new Date() would bend into something else: a day that does not exist
 * (2026-02-31 is not 3 March) or text like "5" (the year 2001).
 */
function parseIsoDate(value: unknown): { date: Date; dayOnly: boolean } | null {
  const parts = typeof value === 'string' ? ISO_DATE.exec(value) : null;
  if (!parts) return null;
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const calendar = new Date(Date.UTC(year, month - 1, day));
  const real = calendar.getUTCFullYear() === year && calendar.getUTCMonth() === month - 1 && calendar.getUTCDate() === day;
  const date = new Date(parts[0]);
  return real && !isNaN(date.getTime()) ? { date, dayOnly: parts[4] === undefined } : null;
}

function isoDateOf(value: unknown, field: string): { date: Date; dayOnly: boolean } {
  const parsed = parseIsoDate(value);
  if (!parsed) throw new BadRequestException(`${field} must be an ISO date or date-time`);
  return parsed;
}

/** The from filter of a list (inclusive): the instant, or the start of the day. */
export function fromFilter(value: unknown): Date {
  return isoDateOf(value, 'from').date;
}

/**
 * The to filter of a list, inclusive, as the end to compare with "<": a day (to=2026-12-01)
 * ends at the next midnight, so the whole 1st is kept, and a date-time keeps its millisecond.
 */
export function toFilterEnd(value: unknown): Date {
  const { date, dayOnly } = isoDateOf(value, 'to');
  return new Date(date.getTime() + (dayOnly ? DAY_MS : 1));
}
