import { Logger } from '@nestjs/common';
import { ConsoleSmsProvider, maskPhone, smsProviderFrom } from './sms.provider.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('maskPhone', () => {
  it('keeps the country code and the last 4 digits', () => {
    expect(maskPhone('+8801712345678')).toBe('+8801•••••5678');
    expect(maskPhone('12345')).toBe('•••••');
  });
});

describe('ConsoleSmsProvider', () => {
  it('logs the text with a masked phone and mails a copy to the mail catcher', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const notify = { sendEmail: vi.fn().mockResolvedValue(true) };

    await new ConsoleSmsProvider(notify).send('+8801712345678', 'Your code is 123456 <b>');

    expect(log).toHaveBeenCalledWith('SMS to +8801•••••5678: Your code is 123456 <b>');
    expect(notify.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'sms-8801712345678@sms.bhorsha.local',
        text: 'Your code is 123456 <b>',
        html: expect.stringContaining('Your code is 123456 &lt;b&gt;'),
      }),
    );
  });
});

describe('ConsoleSmsProvider in production (ALLOW_CONSOLE_SMS)', () => {
  it('warns with the text in the log and mails nothing: the SMTP server may be a real relay', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const notify = { sendEmail: vi.fn() };

    await new ConsoleSmsProvider(notify, false).send('+8801712345678', 'Your code is 123456');

    expect(warn).toHaveBeenCalledWith('SMS to +8801•••••5678 (console provider, not sent): Your code is 123456');
    expect(notify.sendEmail).not.toHaveBeenCalled();
  });

  it('says that its texts only go to the log, unlike in development, where the mail catcher gets them', () => {
    expect(new ConsoleSmsProvider({ sendEmail: vi.fn() }, false).logOnly).toBe(true);
    expect(new ConsoleSmsProvider({ sendEmail: vi.fn() }).logOnly).toBe(false);
  });

  it('survives a mail catcher that fails in development', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const notify = { sendEmail: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) };
    await expect(new ConsoleSmsProvider(notify).send('+8801712345678', 'hello')).resolves.toBeUndefined();
  });
});

describe('smsProviderFrom', () => {
  const config = (values: Record<string, string>) => ({ get: (key: string) => values[key] }) as never;
  const notify = { sendEmail: vi.fn() } as never;

  it('mails no copy in production', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const sendEmail = vi.fn();
    const provider = smsProviderFrom(config({ NODE_ENV: 'production' }), { sendEmail } as never);
    await provider.send('+8801712345678', 'hi');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('uses the console provider by default, also for an empty setting', () => {
    expect(smsProviderFrom(config({}), notify).name).toBe('console');
    expect(smsProviderFrom(config({ SMS_PROVIDER: '' }), notify).name).toBe('console');
  });

  it('refuses a provider it does not have', () => {
    expect(() => smsProviderFrom(config({ SMS_PROVIDER: 'twilio' }), notify)).toThrow(
      'SMS_PROVIDER must be console',
    );
  });
});
