import { EMAIL_HIDDEN, maskContacts, NUMBER_HIDDEN } from './chat-text.js';

describe('maskContacts (R14)', () => {
  it.each([
    ['call me 01712345678', `call me ${NUMBER_HIDDEN}`],
    ['+8801712345678 is my number', `${NUMBER_HIDDEN} is my number`],
    ['0171-234 5678 bhai', `${NUMBER_HIDDEN} bhai`],
    ['+880 1712 345 678', NUMBER_HIDDEN],
    ['(017) 1234-5678', `(${NUMBER_HIDDEN}`],
    ['নম্বর ০১৭১২৩৪৫৬৭৮', `নম্বর ${NUMBER_HIDDEN}`],
    ['wa.me/8801712345678', `wa.me/${NUMBER_HIDDEN}`],
    ['mail me at rider.one@example.com', `mail me at ${EMAIL_HIDDEN}`],
  ])('hides %s', (typed, shown) => {
    expect(maskContacts(typed)).toEqual({ text: shown, masked: true });
  });

  it.each([
    'I am at gate 2, house 14/B',
    'Fare was Tk 250, I will pay cash',
    'Coming in 5 minutes, at 10:30',
    'Road 27, Dhanmondi',
    'আমি ৫ মিনিটে আসছি',
  ])('keeps "%s" as it is', (typed) => {
    expect(maskContacts(typed)).toEqual({ text: typed, masked: false });
  });
});
