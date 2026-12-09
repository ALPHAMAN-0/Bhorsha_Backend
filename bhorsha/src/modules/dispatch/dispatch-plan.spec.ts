import { type AttemptState, nextStep } from './dispatch-plan.js';

const settings = { sequentialOffers: 3, waveSize: 3 };
const attempt = (over: Partial<AttemptState> = {}): AttemptState => ({
  driverId: 1,
  mode: 'SEQUENTIAL',
  status: 'DECLINED',
  open: false,
  ...over,
});
const closed = (n: number, mode: AttemptState['mode'] = 'SEQUENTIAL') =>
  Array.from({ length: n }, (_, i) => attempt({ driverId: i + 1, mode, status: i % 2 ? 'EXPIRED' : 'DECLINED' }));

describe('nextStep (README §11: three one by one, then a wave of three)', () => {
  it('starts with one offer to one driver', () => {
    expect(nextStep([], settings)).toEqual({ kind: 'OFFER', mode: 'SEQUENTIAL', count: 1 });
  });

  it('waits while any offer is open', () => {
    expect(nextStep([attempt({ status: 'OFFERED', open: true })], settings)).toEqual({ kind: 'WAIT' });
    expect(nextStep([...closed(3), attempt({ mode: 'WAVE', status: 'OFFERED', open: true })], settings)).toEqual({
      kind: 'WAIT',
    });
  });

  it('moves on to the next driver after a decline or an expiry', () => {
    expect(nextStep(closed(1), settings)).toEqual({ kind: 'OFFER', mode: 'SEQUENTIAL', count: 1 });
    expect(nextStep(closed(2), settings)).toEqual({ kind: 'OFFER', mode: 'SEQUENTIAL', count: 1 });
  });

  it('offers to the next three together after three sequential offers failed', () => {
    expect(nextStep(closed(3), settings)).toEqual({ kind: 'OFFER', mode: 'WAVE', count: 3 });
  });

  it('gives up when the wave ended without an acceptance', () => {
    expect(nextStep([...closed(3), ...closed(3, 'WAVE')], settings)).toEqual({ kind: 'GIVE_UP' });
  });

  it('gives up after a wave even when it was smaller than asked', () => {
    expect(nextStep([...closed(3), ...closed(1, 'WAVE')], settings)).toEqual({ kind: 'GIVE_UP' });
  });

  it('follows the settings', () => {
    const custom = { sequentialOffers: 1, waveSize: 2 };
    expect(nextStep([], custom)).toEqual({ kind: 'OFFER', mode: 'SEQUENTIAL', count: 1 });
    expect(nextStep(closed(1), custom)).toEqual({ kind: 'OFFER', mode: 'WAVE', count: 2 });
  });
});
