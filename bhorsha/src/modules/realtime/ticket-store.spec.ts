import type { Redis } from 'ioredis';
import { InMemoryTicketStore, RedisTicketStore, TICKET_TTL_SECONDS } from './ticket-store.js';

const OWNER = { userId: 5, sessionId: '1b4e28ba-2fa1-11d2-883f-0016d3cca427' };

describe('InMemoryTicketStore', () => {
  it('gives the owner back once, then never again', async () => {
    const store = new InMemoryTicketStore();
    const ticket = await store.issue(OWNER);
    expect(await store.consume(ticket)).toEqual(OWNER);
    expect(await store.consume(ticket)).toBeNull();
  });

  it('expires after 60 s', async () => {
    let now = 0;
    const store = new InMemoryTicketStore(() => now);
    const ticket = await store.issue(OWNER);
    now = TICKET_TTL_SECONDS * 1000;
    expect(await store.consume(ticket)).toBeNull();
  });

  it('drops expired tickets when a new one is issued, and keeps the live ones', async () => {
    let now = 0;
    const store = new InMemoryTicketStore(() => now);
    await store.issue(OWNER);
    await store.issue(OWNER);
    now = 30_000;
    const live = await store.issue(OWNER);
    expect(store.size).toBe(3);
    now = TICKET_TTL_SECONDS * 1000 + 1;
    await store.issue(OWNER); // the first two have expired
    expect(store.size).toBe(2);
    expect(await store.consume(live)).toEqual(OWNER);
  });

  it('issues in constant time however many tickets are waiting (no scan of the whole map)', async () => {
    const store = new InMemoryTicketStore(() => 0);
    const started = performance.now();
    for (let i = 0; i < 40_000; i++) {
      await store.issue(OWNER);
    }
    expect(store.size).toBe(40_000);
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it('is still valid just before 60 s', async () => {
    let now = 0;
    const store = new InMemoryTicketStore(() => now);
    const ticket = await store.issue(OWNER);
    now = TICKET_TTL_SECONDS * 1000 - 1;
    expect(await store.consume(ticket)).toEqual(OWNER);
  });

  it('refuses a guessed ticket, and every ticket is different and long', async () => {
    const store = new InMemoryTicketStore();
    const a = await store.issue(OWNER);
    const b = await store.issue(OWNER);
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(40);
    expect(await store.consume('guess')).toBeNull();
    expect(await store.consume('')).toBeNull();
  });

  it('forgets expired tickets when a new one is issued', async () => {
    let now = 0;
    const store = new InMemoryTicketStore(() => now);
    const old = await store.issue(OWNER);
    now = 120_000;
    await store.issue(OWNER);
    expect(await store.consume(old)).toBeNull();
  });
});

describe('RedisTicketStore', () => {
  it('stores only a hash of the ticket, with a 60 s expiry, and burns it with GETDEL', async () => {
    const set = vi.fn().mockResolvedValue('OK');
    const getdel = vi.fn().mockResolvedValueOnce(JSON.stringify(OWNER)).mockResolvedValueOnce(null);
    const store = new RedisTicketStore({ set, getdel } as unknown as Redis);
    const ticket = await store.issue(OWNER);
    const [key, value, ex, ttl] = set.mock.calls[0];
    expect(key).toMatch(/^socket:ticket:[0-9a-f]{64}$/);
    expect(key).not.toContain(ticket);
    expect([value, ex, ttl]).toEqual([JSON.stringify(OWNER), 'EX', 60]);
    expect(await store.consume(ticket)).toEqual(OWNER);
    expect(getdel).toHaveBeenCalledWith(key);
    expect(await store.consume(ticket)).toBeNull();
  });
});
