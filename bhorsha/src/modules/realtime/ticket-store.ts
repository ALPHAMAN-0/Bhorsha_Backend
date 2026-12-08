import { createHash, randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';

export const TICKET_STORE = 'TICKET_STORE';
export const TICKET_TTL_SECONDS = 60;

export interface TicketOwner {
  userId: number;
  sessionId: string;
}

/** One-time socket tickets: the ticket itself is never stored, only its hash. */
export interface TicketStore {
  issue(owner: TicketOwner): Promise<string>;
  /** Returns the owner and burns the ticket, or null when it is unknown, used or expired. */
  consume(ticket: string): Promise<TicketOwner | null>;
}

const hash = (ticket: string) => createHash('sha256').update(ticket).digest('hex');
const newTicket = () => randomBytes(32).toString('base64url');
const key = (ticket: string) => `socket:ticket:${hash(ticket)}`;

export class InMemoryTicketStore implements TicketStore {
  private readonly tickets = new Map<string, TicketOwner & { expiresAt: number }>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Tickets held (live, or expired but not yet pruned). */
  get size(): number {
    return this.tickets.size;
  }

  async issue(owner: TicketOwner): Promise<string> {
    const nowMs = this.now();
    // A Map iterates in insertion order and every ticket lives the same time, so the oldest
    // (first) are the first to expire: stop at the first live one. O(1) amortised per issue.
    for (const [h, t] of this.tickets) {
      if (t.expiresAt > nowMs) {
        break;
      }
      this.tickets.delete(h);
    }
    const ticket = newTicket();
    this.tickets.set(hash(ticket), { ...owner, expiresAt: nowMs + TICKET_TTL_SECONDS * 1000 });
    return ticket;
  }

  async consume(ticket: string): Promise<TicketOwner | null> {
    const h = hash(ticket);
    const found = this.tickets.get(h);
    this.tickets.delete(h);
    if (!found || found.expiresAt <= this.now()) {
      return null;
    }
    return { userId: found.userId, sessionId: found.sessionId };
  }
}

export class RedisTicketStore implements TicketStore {
  constructor(private readonly redis: Redis) {}

  async issue(owner: TicketOwner): Promise<string> {
    const ticket = newTicket();
    await this.redis.set(key(ticket), JSON.stringify(owner), 'EX', TICKET_TTL_SECONDS);
    return ticket;
  }

  async consume(ticket: string): Promise<TicketOwner | null> {
    const raw = await this.redis.getdel(key(ticket)); // atomic: two sockets can't both win
    return raw ? (JSON.parse(raw) as TicketOwner) : null;
  }
}
