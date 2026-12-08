import { Injectable, Logger } from '@nestjs/common';
import * as net from 'node:net';

export interface EmailDispatchOptions {
  to: string;
  subject: string;
  html: string;
  text?: string;
  priority?: 'high' | 'normal';
  /** The sender name the rider sees. SOS alerts keep the default. */
  fromName?: string;
}

/** The last line of a server reply: "250 ok" or a bare "250". "250-..." lines come before it. */
const LAST_REPLY_LINE = /^(\d{3})(?: |$)/;
/** The reply each step waits for: greeting, HELO, MAIL FROM, RCPT TO, DATA, the message. */
const EXPECTED_REPLY = ['220', '250', '250', '250', '354', '250'];
/** Silence from the server for this long ends the attempt. */
const IDLE_MS = 3_000;
/** The whole exchange ends after this, even with a server that answers slowly. */
const DEADLINE_MS = 10_000;

/** A header value on one line: a line break would start a new header. */
function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ');
}

/**
 * The message body as SMTP needs it: CRLF line ends, and a dot doubled at the start of a line
 * (RFC 5321 4.5.2), so a line with only "." in the HTML can't end the message early.
 */
function smtpBody(html: string): string {
  return html.replace(/\r?\n/g, '\r\n').replace(/(^|\n)\./g, '$1..');
}

/** A display name inside "...": one line, without a quote or backslash that would end it early. */
function displayName(value: string): string {
  return oneLine(value).replace(/["\\]/g, '');
}

@Injectable()
export class NotifyService {
  private readonly logger = new Logger(NotifyService.name);
  private readonly host = process.env.MAIL_HOST || 'localhost';
  private readonly port = Number(process.env.MAIL_PORT) || 1025;
  private readonly from = process.env.MAIL_FROM || 'emergency@bhorsha.com';

  /**
   * Sends one email by SMTP and answers whether the server accepted it. Always settles: on a
   * refusal (a 4xx or 5xx reply), a closed connection, 3 s of silence or 10 s in all, with false.
   */
  async sendEmail(opts: EmailDispatchOptions): Promise<boolean> {
    // A line break in the address would add SMTP commands of its own.
    if (/[\r\n<>]/.test(opts.to)) {
      this.logger.warn('Refused to email an address with a line break or an angle bracket');
      return false;
    }
    const message = [
      `From: "${displayName(opts.fromName ?? 'Bhorsha Safety Desk')}" <${this.from}>`,
      `To: <${opts.to}>`,
      `Subject: ${oneLine(opts.subject)}`,
      `X-Priority: ${opts.priority === 'high' ? '1 (Highest)' : '3 (Normal)'}`,
      `MIME-Version: 1.0`,
      `Content-Type: text/html; charset=UTF-8`,
      ``,
      smtpBody(opts.html),
      `.`,
      ``,
    ].join('\r\n');

    return new Promise((resolve) => {
      const client = new net.Socket();
      let step = 0;
      let finished = false;
      let pending = '';

      const finish = (ok: boolean) => {
        if (!finished) {
          finished = true;
          clearTimeout(deadline);
          if (ok) {
            // Says goodbye; the server closes the connection (or the idle timeout does).
            client.end(`QUIT\r\n`);
          } else {
            client.destroy();
          }
          resolve(ok);
        }
      };
      const deadline = setTimeout(() => {
        this.logger.warn(`SMTP to ${this.host}:${this.port} took longer than ${DEADLINE_MS / 1000}s`);
        finish(false);
      }, DEADLINE_MS);

      const onReply = (code: string, line: string) => {
        if (code !== EXPECTED_REPLY[step]) {
          this.logger.warn(`SMTP server ${this.host}:${this.port} refused the email: ${line.slice(0, 200)}`);
          finish(false);
          return;
        }
        step += 1;
        if (step === 1) {
          client.write(`HELO bhorsha.local\r\n`);
        } else if (step === 2) {
          client.write(`MAIL FROM:<${this.from}>\r\n`);
        } else if (step === 3) {
          client.write(`RCPT TO:<${opts.to}>\r\n`);
        } else if (step === 4) {
          client.write(`DATA\r\n`);
        } else if (step === 5) {
          client.write(message);
        } else {
          this.logger.log(`[SMTP] Successfully delivered email "${opts.subject}" to ${opts.to}`);
          finish(true);
        }
      };

      client.setTimeout(IDLE_MS);
      client.on('timeout', () => {
        if (!finished) {
          this.logger.warn(`SMTP connection timed out to ${this.host}:${this.port}`);
        }
        finish(false);
        client.destroy();
      });
      client.on('error', (err) => {
        this.logger.warn(`SMTP delivery error (${this.host}:${this.port}): ${err.message}`);
        finish(false);
      });
      // The server hung up before it took the message, e.g. right after a 421.
      client.on('close', () => {
        if (!finished) {
          this.logger.warn(`SMTP server ${this.host}:${this.port} closed the connection`);
          finish(false);
        }
      });
      // A reply can come in pieces, or several lines at once ("220-...", then "220 ...").
      client.on('data', (data) => {
        pending += data.toString('utf8');
        let end = pending.indexOf('\n');
        while (end !== -1 && !finished) {
          const line = pending.slice(0, end).replace(/\r$/, '');
          pending = pending.slice(end + 1);
          const last = LAST_REPLY_LINE.exec(line);
          if (last) {
            onReply(last[1], line);
          }
          end = pending.indexOf('\n');
        }
      });

      client.connect(this.port, this.host);
    });
  }
}
