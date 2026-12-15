import { Logger } from '@nestjs/common';
import * as net from 'node:net';
import { NotifyService } from './notify.service.js';

interface Behaviour {
  /** What the server says on connect; null says nothing. */
  greeting?: string | null;
  /** Hang up right after the greeting. */
  hangUp?: boolean;
  /** The reply to RCPT TO. */
  rcpt?: string;
}

/**
 * A small SMTP server on a free port. Every reply goes out in two pieces, split after its
 * second character, as a slow network can deliver it. The message lines it keeps are un-stuffed
 * the way a real server does it ("..x" back to ".x").
 */
async function smtpServer(behaviour: Behaviour = {}) {
  const commands: string[] = [];
  const messageLines: string[] = [];
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    socket.on('error', () => undefined);
    const send = (reply: string) => {
      socket.write(reply.slice(0, 2));
      setTimeout(() => socket.write(reply.slice(2)), 5);
    };
    const greeting = behaviour.greeting === undefined ? '220-mail.test ESMTP\r\n220 ready\r\n' : behaviour.greeting;
    if (greeting !== null) {
      send(greeting);
    }
    if (behaviour.hangUp) {
      setTimeout(() => socket.end(), 20);
      return;
    }
    let buffer = '';
    let inData = false;
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let end = buffer.indexOf('\r\n');
      while (end !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            send('250 queued\r\n');
          } else {
            messageLines.push(line.startsWith('.') ? line.slice(1) : line);
          }
        } else {
          commands.push(line);
          if (line.startsWith('HELO')) send('250 hello\r\n');
          else if (line.startsWith('MAIL FROM')) send('250 ok\r\n');
          else if (line.startsWith('RCPT TO')) send(behaviour.rcpt ?? '250 ok\r\n');
          else if (line === 'DATA') {
            inData = true;
            send('354 go ahead\r\n');
          } else if (line === 'QUIT') socket.end('221 bye\r\n');
        }
        end = buffer.indexOf('\r\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    port,
    commands,
    messageLines,
    connections: () => connections,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function serviceFor(port: number): NotifyService {
  vi.stubEnv('MAIL_HOST', '127.0.0.1');
  vi.stubEnv('MAIL_PORT', String(port));
  vi.stubEnv('MAIL_FROM', 'safety@bhorsha.test');
  return new NotifyService();
}

const email = {
  to: 'desk@bhorsha.test',
  subject: 'SOS from User #12',
  html: '<p>first</p>\n.\nQUIT\n<p>last</p>',
};

describe('NotifyService.sendEmail', () => {
  let server: Awaited<ReturnType<typeof smtpServer>>;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    await server?.close();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('delivers through replies that come in pieces and over several lines', async () => {
    server = await smtpServer();

    await expect(serviceFor(server.port).sendEmail(email)).resolves.toBe(true);

    await server.close(); // once the client has said goodbye and hung up
    expect(server.commands).toEqual([
      'HELO bhorsha.local',
      'MAIL FROM:<safety@bhorsha.test>',
      'RCPT TO:<desk@bhorsha.test>',
      'DATA',
      'QUIT',
    ]);
  });

  it('sends the whole HTML, even a line with only a dot', async () => {
    server = await smtpServer();

    await serviceFor(server.port).sendEmail(email);

    const body = server.messageLines.slice(server.messageLines.indexOf('') + 1);
    expect(body).toEqual(['<p>first</p>', '.', 'QUIT', '<p>last</p>']);
  });

  it('doubles a dot only at the start of a line, not after a lone carriage return', async () => {
    server = await smtpServer();

    await serviceFor(server.port).sendEmail({ ...email, html: '<p>a\r.b</p>\n.c' });

    const body = server.messageLines.slice(server.messageLines.indexOf('') + 1);
    expect(body).toEqual(['<p>a\r.b</p>', '.c']);
  });

  it('keeps the sender name one quoted string', async () => {
    server = await smtpServer();

    await serviceFor(server.port).sendEmail({ ...email, fromName: 'Bhorsha" <evil@else.test>\\' });

    expect(server.messageLines).toContain('From: "Bhorsha <evil@else.test>" <safety@bhorsha.test>');
  });

  it('answers false at once when the server hangs up', async () => {
    server = await smtpServer({ greeting: null, hangUp: true });
    const started = Date.now();

    await expect(serviceFor(server.port).sendEmail(email)).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('answers false at once when the server refuses the greeting and hangs up', async () => {
    server = await smtpServer({ greeting: '421 too busy, try later\r\n', hangUp: true });

    await expect(serviceFor(server.port).sendEmail(email)).resolves.toBe(false);
    expect(server.commands).toEqual([]);
  });

  it('answers false at once on a refused recipient, without sending the message', async () => {
    server = await smtpServer({ rcpt: '550 no such mailbox\r\n' });
    const started = Date.now();

    await expect(serviceFor(server.port).sendEmail(email)).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(server.commands).not.toContain('DATA');
  });

  it('refuses an address with a line break before connecting', async () => {
    server = await smtpServer();

    const sent = await serviceFor(server.port).sendEmail({
      ...email,
      to: 'desk@bhorsha.test>\r\nRCPT TO:<someone@else.test',
    });

    expect(sent).toBe(false);
    expect(server.connections()).toBe(0);
  });

  it('keeps the subject on one line', async () => {
    server = await smtpServer();

    await serviceFor(server.port).sendEmail({ ...email, subject: 'Hi\r\nBcc: someone@else.test' });

    expect(server.messageLines).toContain('Subject: Hi Bcc: someone@else.test');
    expect(server.messageLines.some((line) => line.startsWith('Bcc:'))).toBe(false);
  });
});

describe('NotifyService.sendEmail with MAIL_PROVIDER=resend', () => {
  function resendService(): NotifyService {
    vi.stubEnv('MAIL_PROVIDER', 'resend');
    vi.stubEnv('RESEND_API_KEY', 're_test_key');
    vi.stubEnv('MAIL_FROM', 'no-reply@bhorsha.test');
    return new NotifyService();
  }
  function stubFetch(response: Response | Error) {
    const fetchMock = vi.fn(() => (response instanceof Error ? Promise.reject(response) : Promise.resolve(response)));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }
  function sentRequest(fetchMock: ReturnType<typeof stubFetch>) {
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    return { url, init, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) };
  }

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('posts the email to Resend with the key, the sender name and the idempotency key', async () => {
    const fetchMock = stubFetch(new Response(JSON.stringify({ id: 'e-1' }), { status: 200 }));

    const sent = await resendService().sendEmail({
      to: 'rahim@example.com',
      subject: 'Welcome\r\nBcc: someone@else.test',
      html: '<p>hi</p>',
      text: 'hi',
      fromName: 'Bhorsha',
      idempotencyKey: 'welcome-user/7',
    });

    expect(sent).toBe(true);
    const { url, init, headers, body } = sentRequest(fetchMock);
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(headers).toEqual({
      Authorization: 'Bearer re_test_key',
      'Content-Type': 'application/json',
      'Idempotency-Key': 'welcome-user/7',
    });
    expect(body).toEqual({
      from: 'Bhorsha <no-reply@bhorsha.test>',
      to: ['rahim@example.com'],
      subject: 'Welcome Bcc: someone@else.test',
      html: '<p>hi</p>',
      text: 'hi',
    });
  });

  it('marks a high-priority email and keeps the default sender name', async () => {
    const fetchMock = stubFetch(new Response('{}', { status: 200 }));

    await resendService().sendEmail({ ...email, priority: 'high' });

    const { headers, body } = sentRequest(fetchMock);
    expect(headers).not.toHaveProperty('Idempotency-Key');
    expect(body.from).toBe('Bhorsha Safety Desk <no-reply@bhorsha.test>');
    expect(body.headers).toEqual({ 'X-Priority': '1 (Highest)' });
    expect(body).not.toHaveProperty('text');
  });

  it('answers false when Resend refuses the email', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    stubFetch(new Response(JSON.stringify({ name: 'validation_error', message: 'domain not verified' }), { status: 403 }));

    await expect(resendService().sendEmail(email)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 403'));
  });

  it('answers false, without throwing, when the network fails or times out', async () => {
    stubFetch(new Error('The operation was aborted due to timeout'));

    await expect(resendService().sendEmail(email)).resolves.toBe(false);
  });

  it('refuses an address with a line break before calling Resend', async () => {
    const fetchMock = stubFetch(new Response('{}', { status: 200 }));

    const sent = await resendService().sendEmail({ ...email, to: 'a@b.test\r\nx' });

    expect(sent).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
