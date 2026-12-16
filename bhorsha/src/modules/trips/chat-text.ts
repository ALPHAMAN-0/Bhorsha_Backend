/**
 * Masked contact (R14, FR-TR-4, ADR-012): riders and drivers talk in the app and never swap phone
 * numbers or email addresses, so no fare is haggled outside it. Anything that looks like one is
 * hidden before the message is stored.
 */
export const NUMBER_HIDDEN = '[number hidden]';
export const EMAIL_HIDDEN = '[email hidden]';
export const MAX_MESSAGE_LENGTH = 500;

/** Western and Bangla digits. */
const DIGIT = '[0-9০-৯]';
/**
 * 8 or more digits, optionally after a + and with spaces, dots, dashes or brackets between them: a
 * phone number however it is typed (01712-345678, +880 1712 345 678, ০১৭১২৩৪৫৬৭৮). A fare, a time or
 * a house number has fewer digits and stays.
 */
const PHONE = new RegExp(`\\+?${DIGIT}(?:[\\s().-]{0,2}${DIGIT}){7,}`, 'gu');
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;

export interface MaskedText {
  text: string;
  /** True when something was hidden. */
  masked: boolean;
}

export function maskContacts(text: string): MaskedText {
  const hidden = text.replace(EMAIL, EMAIL_HIDDEN).replace(PHONE, NUMBER_HIDDEN);
  return { text: hidden, masked: hidden !== text };
}
