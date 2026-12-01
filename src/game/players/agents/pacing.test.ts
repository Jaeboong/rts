import { describe, expect, it } from 'vitest';

import { Pacer } from './pacing';

describe('Pacer', () => {
  it('fires the first time regardless of tick', () => {
    expect(new Pacer({ minGapTicks: 100, heartbeatTicks: 400 }).shouldFire(0, 'a')).toBe(true);
  });

  it('holds inside the minimum gap even when the situation changed', () => {
    const p = new Pacer({ minGapTicks: 100, heartbeatTicks: 400 });
    p.markFired(0, 'a');
    expect(p.shouldFire(50, 'b')).toBe(false);
  });

  it('fires after the gap when the signature changed', () => {
    const p = new Pacer({ minGapTicks: 100, heartbeatTicks: 400 });
    p.markFired(0, 'a');
    expect(p.shouldFire(100, 'b')).toBe(true);
  });

  it('waits for the heartbeat when nothing changed', () => {
    const p = new Pacer({ minGapTicks: 100, heartbeatTicks: 400 });
    p.markFired(0, 'a');
    expect(p.shouldFire(399, 'a')).toBe(false);
    expect(p.shouldFire(400, 'a')).toBe(true);
  });
});
