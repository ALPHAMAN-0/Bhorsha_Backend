import { ForbiddenException } from '@nestjs/common';

/** People read this in a refusal, so it is a Dhaka time in words, not an ISO date. */
const DHAKA_TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', dateStyle: 'long', timeStyle: 'short' });

/** Anything that carries users.suspended_until: the request user, or a user row. */
export interface MaybeSuspended {
  suspendedUntil?: Date | string | null;
}

/** When the user's suspension ends, or null when they are not suspended right now. */
export function suspendedUntilOf(user: MaybeSuspended | null | undefined): Date | null {
  const raw = user?.suspendedUntil;
  if (!raw) {
    return null;
  }
  const until = new Date(raw);
  return until.getTime() > Date.now() ? until : null;
}

/**
 * Refuses a suspended user (403, with the end date) an action that needs a user in good standing:
 * booking, going online, accepting, offering a route, asking to join. Logging in, reading their own
 * data, cancelling, finishing a trip and filing appeals stay open, so they do not call this.
 */
export function assertNotSuspended(
  user: MaybeSuspended | null | undefined,
  subject = 'Your account',
): void {
  const until = suspendedUntilOf(user);
  if (until) {
    throw new ForbiddenException(`${subject} is suspended until ${DHAKA_TIME.format(until)}`);
  }
}
