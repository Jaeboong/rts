import { describe, expect, it } from 'vitest';

import { createWorld } from './world';
import {
  INCOME_WINDOW_TICKS,
  createIncomeTracker,
  incomePerMin,
  recordSnapshot,
} from './income-tracker';

// Helper: simulate N snapshots where each iteration sets totals via the
// supplied mutator BEFORE recording. Mirrors the per-tick contract in
// simulate.ts (deposits/spends settle THEN we sample).
function snapshot(
  world: ReturnType<typeof createWorld>,
  tracker: ReturnType<typeof createIncomeTracker>,
  count: number,
  mutate: (tick: number) => void,
): void {
  for (let i = 0; i < count; i++) {
    mutate(i);
    recordSnapshot(world, tracker);
  }
}

describe('income-tracker — empty + single-sample edge cases', () => {
  it('returns 0 with zero samples recorded', () => {
    const tracker = createIncomeTracker();
    expect(incomePerMin(tracker, 'player', 'minerals')).toBe(0);
    expect(incomePerMin(tracker, 'player', 'gas')).toBe(0);
    expect(incomePerMin(tracker, 'enemy', 'minerals')).toBe(0);
  });

  it('returns 0 with exactly one sample (no delta possible)', () => {
    const w = createWorld();
    const tracker = createIncomeTracker();
    w.resources.player = 500;
    recordSnapshot(w, tracker);
    expect(incomePerMin(tracker, 'player', 'minerals')).toBe(0);
  });
});

describe('income-tracker — partial-fill scaling', () => {
  it('100 minerals over 20 ticks (1s) → 6000/min for player', () => {
    const w = createWorld();
    const tracker = createIncomeTracker();
    w.resources.player = 0;
    snapshot(w, tracker, 21, (i) => {
      // 0,5,10,...,100 across 21 samples (20 gaps = 1s @ 20Hz).
      w.resources.player = i * 5;
    });
    // 100 minerals / 1s = 100/sec = 6000/min
    expect(incomePerMin(tracker, 'player', 'minerals')).toBe(6000);
  });

  it('60 gas over 200 ticks (10s) → 360/min', () => {
    const w = createWorld();
    const tracker = createIncomeTracker();
    w.gas.player = 0;
    // 200 samples, gaps=199. delta = (200-1)*0.3 = 59.7 ≈ 60 across 9.95s.
    // To hit exact arithmetic, do total=60, samples=201 (200 gaps = 10s).
    snapshot(w, tracker, 201, (i) => {
      w.gas.player = (i * 60) / 200;
    });
    // delta=60 across 200 gaps = 10s. 60/10 = 6/sec → 360/min.
    expect(incomePerMin(tracker, 'player', 'gas')).toBe(360);
  });
});

describe('income-tracker — negative income (net spend)', () => {
  it('reports negative per-min when totals decrease over the window', () => {
    const w = createWorld();
    const tracker = createIncomeTracker();
    w.resources.player = 1000;
    snapshot(w, tracker, 21, (i) => {
      // Spend 25/tick → 500 gone over 20 gaps (1s)
      w.resources.player = 1000 - i * 25;
    });
    // delta = -500 over 1s → -30000/min
    expect(incomePerMin(tracker, 'player', 'minerals')).toBe(-30000);
  });
});

describe('income-tracker — buffer wrap (FIFO)', () => {
  it('retains only the last N=200 samples; older values are evicted', () => {
    const w = createWorld();
    const tracker = createIncomeTracker();
    // Phase 1: ramp resources from 0 → 1000 across 100 samples.
    snapshot(w, tracker, 100, (i) => {
      w.resources.player = i * 10;
    });
    // Phase 2: hold steady at 990 for the next 250 samples — far past the
    // 200 capacity, evicting all phase-1 entries.
    snapshot(w, tracker, 250, () => {
      w.resources.player = 990;
    });
    // Buffer is now fully populated by phase-2 plateau samples → income = 0.
    expect(incomePerMin(tracker, 'player', 'minerals')).toBe(0);
  });

  it('windows correctly when wrap point lies between newest and oldest', () => {
    const w = createWorld();
    const tracker = createIncomeTracker();
    // Fill capacity exactly, then push 50 more samples — wrap halfway.
    const total = INCOME_WINDOW_TICKS + 50;
    snapshot(w, tracker, total, (i) => {
      // Each tick adds 1 mineral.
      w.resources.player = i;
    });
    // Buffer holds samples [total-200 .. total-1]. delta = 199 across 199
    // gaps = 9.95s → 199 * 60 / 9.95 = 1200/min.
    const result = incomePerMin(tracker, 'player', 'minerals');
    // 199 / 9.95 * 60 = 1200 exactly: 199 * 60 = 11940, 11940 / 9.95 = 1200.
    expect(result).toBeCloseTo(1200, 6);
  });
});

describe('income-tracker — per-team / per-resource isolation', () => {
  it('tracks player and enemy minerals independently', () => {
    const w = createWorld();
    const tracker = createIncomeTracker();
    snapshot(w, tracker, 21, (i) => {
      w.resources.player = i * 5; // 100 over 1s
      w.resources.enemy = i * 1; // 20 over 1s
    });
    expect(incomePerMin(tracker, 'player', 'minerals')).toBe(6000);
    expect(incomePerMin(tracker, 'enemy', 'minerals')).toBe(1200);
  });

  it('tracks minerals and gas independently for the same team', () => {
    const w = createWorld();
    const tracker = createIncomeTracker();
    snapshot(w, tracker, 21, (i) => {
      w.resources.player = i * 5;
      w.gas.player = i * 2; // 40 over 1s
    });
    expect(incomePerMin(tracker, 'player', 'minerals')).toBe(6000);
    expect(incomePerMin(tracker, 'player', 'gas')).toBe(2400);
  });
});

describe('income-tracker — wired into createWorld / resetWorld', () => {
  it('createWorld() initializes a fresh tracker', () => {
    const w = createWorld();
    expect(w.incomeTracker).toBeDefined();
    expect(w.incomeTracker.capacity).toBe(INCOME_WINDOW_TICKS);
    // Empty buffer reports 0 income.
    expect(incomePerMin(w.incomeTracker, 'player', 'minerals')).toBe(0);
  });
});
