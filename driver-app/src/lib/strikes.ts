import { formatDateTime } from './messages';
import type { Appeal, Strike } from './types';

/** Whether a strike still counts towards a suspension. */
export function strikeWords(strike: Strike, now: number): string {
  if (strike.status !== 'ACTIVE') {
    return 'Taken back.';
  }
  return Date.parse(strike.expires_at) > now
    ? `Counts until ${formatDateTime(strike.expires_at)}.`
    : 'No longer counts.';
}

/** What came of an appeal, with the reason the Bhorsha team gave. */
export function appealWords(appeal: Appeal): string {
  if (appeal.status === 'PENDING') {
    return `You appealed on ${formatDateTime(appeal.created_at)}. The Bhorsha team reads it.`;
  }
  const answer =
    appeal.status === 'ACCEPTED'
      ? 'Your appeal was accepted'
      : 'Your appeal was turned down';
  return appeal.decision_reason
    ? `${answer}: ${appeal.decision_reason}`
    : `${answer}.`;
}
