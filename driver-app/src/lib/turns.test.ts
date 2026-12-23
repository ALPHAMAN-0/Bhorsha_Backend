import { describe, expect, it } from 'vitest';
import { createTurns } from './turns';

describe('createTurns', () => {
  it('drops an old answer that arrives after a newer one', () => {
    const turns = createTurns();
    const [first, second] = [turns.take(), turns.take()];
    expect(second()).toBe(true);
    expect(first()).toBe(false);
  });

  it('lets answers through in order', () => {
    const turns = createTurns();
    const [first, second] = [turns.take(), turns.take()];
    expect(first()).toBe(true);
    expect(second()).toBe(true);
  });
});
