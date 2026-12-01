import { describe, expect, it, vi } from 'vitest';

import { spawnUnit } from '../entities';
import { cellToPx, createWorld } from '../world';

import { applyAICommand } from './command-applier';

// Phase 68-C: bare `move` / `attack` against ANY military entity is rejected
// outright with a "use attackMove" hint. Workers can still receive plain
// move; attackMove is unaffected for everyone. This file pins the rejection
// contract; the original command-applier.test.ts retains the worker-path
// happy-cases and the "Result.reason" shape coverage.

describe('applyAICommand: Phase 68-C military move/attack ban', () => {
  it('rejects move against marines with the "use attackMove" hint', () => {
    const w = createWorld();
    const m1 = spawnUnit(w, 'marine', 'player', cellToPx(5, 5));
    const m2 = spawnUnit(w, 'marine', 'player', cellToPx(6, 5));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = applyAICommand(w, 'player', {
      type: 'move',
      unitIds: [m1.id, m2.id],
      target: { x: 200, y: 200 },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain('attackMove');
      expect(r.reason).toContain('not move');
    }
    // No entity command should have been written when the whole batch is rejected.
    expect(m1.command).toBeNull();
    expect(m2.command).toBeNull();
    warn.mockRestore();
  });

  it('rejects move against tanks/tank-lights/medics in any combination', () => {
    const w = createWorld();
    const tank = spawnUnit(w, 'tank', 'player', cellToPx(5, 5));
    const tl = spawnUnit(w, 'tank-light', 'player', cellToPx(6, 5));
    const med = spawnUnit(w, 'medic', 'player', cellToPx(7, 5));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const u of [tank, tl, med]) {
      const r = applyAICommand(w, 'player', {
        type: 'move',
        unitIds: [u.id],
        target: { x: 200, y: 200 },
      });
      expect(r.ok).toBe(false);
      expect(u.command).toBeNull();
    }
    warn.mockRestore();
  });

  it('rejects attack against tanks with the "use attackMove" hint', () => {
    const w = createWorld();
    const t = spawnUnit(w, 'tank', 'player', cellToPx(5, 5));
    const enemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(20, 20));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = applyAICommand(w, 'player', {
      type: 'attack',
      unitIds: [t.id],
      targetId: enemy.id,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain('attackMove');
      expect(r.reason).toContain('not attack');
    }
    expect(t.command).toBeNull();
    warn.mockRestore();
  });

  it('move against workers ALONE still works (no military in unitIds)', () => {
    const w = createWorld();
    const wkr = spawnUnit(w, 'worker', 'player', cellToPx(5, 5));
    const r = applyAICommand(w, 'player', {
      type: 'move',
      unitIds: [wkr.id],
      target: { x: 200, y: 200 },
    });
    expect(r.ok).toBe(true);
    expect(wkr.command?.type).toBe('move');
  });

  it('rejects mixed move (worker + marine) — single military presence is enough', () => {
    const w = createWorld();
    const wkr = spawnUnit(w, 'worker', 'player', cellToPx(5, 5));
    const marine = spawnUnit(w, 'marine', 'player', cellToPx(6, 5));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = applyAICommand(w, 'player', {
      type: 'move',
      unitIds: [wkr.id, marine.id],
      target: { x: 200, y: 200 },
    });
    expect(r.ok).toBe(false);
    expect(wkr.command).toBeNull();
    expect(marine.command).toBeNull();
    warn.mockRestore();
  });

  it('attackMove against any military still works (the allowed alternative)', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(5, 5));
    const t = spawnUnit(w, 'tank', 'player', cellToPx(6, 5));
    const r = applyAICommand(w, 'player', {
      type: 'attackMove',
      unitIds: [m.id, t.id],
      target: { x: 200, y: 200 },
    });
    expect(r.ok).toBe(true);
    expect(m.command?.type).toBe('attackMove');
    expect(t.command?.type).toBe('attackMove');
  });

  it('attackMove with retreat arms auto-retreat; a plain attackMove disarms it', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(5, 5));
    applyAICommand(w, 'player', {
      type: 'attackMove',
      unitIds: [m.id],
      target: { x: 200, y: 200 },
      retreat: { hpPct: 0.4, pos: { x: 80, y: 80 } },
    });
    expect(m.autoRetreatHpPct).toBe(0.4);
    expect(m.retreatPos).toEqual({ x: 80, y: 80 });
    applyAICommand(w, 'player', {
      type: 'attackMove',
      unitIds: [m.id],
      target: { x: 300, y: 200 },
    });
    expect(m.autoRetreatHpPct).toBeUndefined();
    expect(m.retreatPos).toBeUndefined();
  });

  it('does NOT reject when military ids are stale / dead / wrong-team', () => {
    // Stale id — game.entities lookup misses, no military match → falls
    // through to the existing "no valid owned units" path (still ok=false but
    // for a different reason). Wrong-team marine id is also ignored by the
    // ownership filter in unitIdsContainOwnMilitary.
    const w = createWorld();
    const enemyMarine = spawnUnit(w, 'marine', 'enemy', cellToPx(20, 20));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = applyAICommand(w, 'player', {
      type: 'move',
      unitIds: [99999, enemyMarine.id],
      target: { x: 200, y: 200 },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      // The reason here should be "no valid owned units", NOT the military hint.
      expect(r.reason).toContain('no valid owned units');
    }
    warn.mockRestore();
  });
});
