/**
 * The phone number the way the API wants it (+8801712345678), from the ways people type it:
 * 01712345678, 1712345678, 880 1712-345678. Anything else is returned as typed, and the API says
 * what is wrong with it.
 */
export function toBdPhone(typed: string): string {
  const compact = typed.replace(/[\s()-]/g, '');
  const local = /^(?:\+?880|0)?(1[3-9]\d{8})$/.exec(compact)?.[1];
  return local ? `+880${local}` : typed.trim();
}
