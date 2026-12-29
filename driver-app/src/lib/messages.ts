/** Turns the API's messages into words for a driver. The API decides; this only rewords. */

const FIELD_NAMES: Record<string, string> = {
  regNo: 'Number plate',
  otp: 'Code',
  phone: 'Phone',
  password: 'Password',
  newPassword: 'New password',
  fullName: 'Name',
  name: 'Name',
  relation: 'Relation',
  email: 'Email',
  licenceNo: 'Licence number',
  amountTk: 'Amount',
  changeTk: 'Change',
  note: 'Note',
  text: 'Message',
  comment: 'Comment',
  statement: 'Appeal',
  pin: 'PIN',
};

const REWORDED: [RegExp, string][] = [
  [
    /^GPS accuracy of (\d+)[\d.]* m is worse than \d+ m$/,
    'Your GPS is off by $1 m. Move to open sky.',
  ],
  [
    /^Impossible speed: .*$/,
    'Your location jumped too far. It will be sent again in a minute.',
  ],
  [
    /^Mock locations are not accepted$/,
    'Turn off the fake location app on this phone.',
  ],
  [/^Seat no longer available$/, 'That seat is gone.'],
  [
    /^A request with this Idempotency-Key is still running.*$/,
    'Still working on it. Wait a moment.',
  ],
];

const ISO_TIME =
  /\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)/g;

/** "30 Dec, 4:00 pm" for a time from the API, in the phone's own time zone. */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

/** "30 Dec". */
export function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
  });
}

/** "4:00 pm". */
export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export function plainWords(message: string): string {
  for (const [pattern, words] of REWORDED) {
    if (pattern.test(message)) {
      return message.replace(pattern, words);
    }
  }
  return message
    .replace(/\s*\((?:GET|POST|PUT|PATCH|DELETE) \/[^)]*\)/g, '')
    .replace(ISO_TIME, (iso) => formatDateTime(iso));
}

/** The page where the driver can sort out what the API refused, if there is one. */
export function helpFor(
  message: string,
): { href: string; label: string } | null {
  if (/settle your dues|dues limit/.test(message)) {
    return { href: '/earnings/', label: 'Pay what you owe' };
  }
  if (/suspended/.test(message)) {
    return { href: '/strikes/', label: 'See why' };
  }
  return null;
}

interface FieldError {
  field?: unknown;
  messages?: unknown;
}

/** "Number plate must look like …" from a VALIDATION_FAILED answer's details, or null. */
export function fieldMessages(details: unknown): string | null {
  if (!Array.isArray(details)) {
    return null;
  }
  const lines = details.flatMap((detail: FieldError | string) => {
    if (typeof detail === 'string') {
      return [detail];
    }
    const field = typeof detail?.field === 'string' ? detail.field : '';
    const messages = Array.isArray(detail?.messages) ? detail.messages : [];
    const name = FIELD_NAMES[field];
    return messages
      .filter((m): m is string => typeof m === 'string')
      .slice(0, 1) // one reason a field is enough
      .map((m) =>
        name && m.startsWith(`${field} `) ? name + m.slice(field.length) : m,
      );
  });
  return lines.length > 0 ? lines.map((line) => `${line}.`).join(' ') : null;
}
