import { describe, expect, it } from 'vitest';

import { spawnUnit } from '../entities';
import { cellToPx, createWorld } from '../world';
import { applyAICommand, jitterTarget } from './command-applier';
import type { AICommand } from './types';

/**
 * Phase 68-B — per-unit jitter on group attackMove/move dispatch.
 *
 * Without jitter, an LLM-issued attackMove with N unit ids assigns the SAME
 * pixel target to every unit. They march in a single-file column to that
 * point, stack, and die to defenders. The dispatcher now jitters each unit's
 * destination on a small ring keyed by id.
 *
 * Contract pinned by these tests:
 *  - count < 4 → raw target preserved verbatim (precision preserved)
 *  - count ≥ 4 → per-unit targets DIFFER from each other (no stacking)
 *  - count ≥ 4 → spread radius ≤ ~32 px (still within one A* cell ring)
 *  - jitter is DETERMINISTIC by unitId (same ids → same output)
 */

describe('jitterTarget — pure helper', () => {
  it('returns the raw target when count < MIN_GROUP_FOR_JITTER (3)', () => {
    const target = { x: 1000, y: 2000 };
    for (let id = 1; id <= 5; id++) {
      const out = jitterTarget(target, id, 3);
      expect(out).toEqual({ x: 1000, y: 2000 });
    }
  });

  it('returns the raw target when count === 1 (single-unit precision command)', () => {
    const out = jitterTarget({ x: 500, y: 500 }, 7, 1);
    expect(out).toEqual({ x: 500, y: 500 });
  });

  it('produces distinct offsets for distinct unit ids when count ≥ 4', () => {
    const target = { x: 1000, y: 2000 };
    const seen = new Set<string>();
    for (let id = 1; id <= 8; id++) {
      const out = jitterTarget(target, id, 8);
      seen.add(`${out.x.toFixed(3)},${out.y.toFixed(3)}`);
    }
    // 8 ring positions × 3 distance bands = 24 unique offsets in principle.
    // For ids 1..8, all should produce distinct (cos·dist, sin·dist) pairs.
    expect(seen.size).toBe(8);
  });

  it('keeps the offset within roughly one cell ring (~32 px max)', () => {
    const target = { x: 1000, y: 1000 };
    let maxOffset = 0;
    for (let id = 0; id <= 64; id++) {
      const out = jitterTarget(target, id, 8);
      const dx = out.x - target.x;
      const dy = out.y - target.y;
      const d = Math.hypot(dx, dy);
      if (d > maxOffset) maxOffset = d;
    }
    // Worst case is JITTER_DIST_BASE + (JITTER_DIST_MOD - 1) * JITTER_DIST_STEP
    // = 8 + 2*8 = 24 px. Anything beyond CELL*2 (32 px) would risk crossing
    // a building footprint and breaking pathing.
    expect(maxOffset).toBeLessThanOrEqual(32);
  });

  it('is deterministic — same inputs produce identical outputs', () => {
    const a = jitterTarget({ x: 100.5, y: 200.5 }, 17, 12);
    const b = jitterTarget({ x: 100.5, y: 200.5 }, 17, 12);
    expect(a).toEqual(b);
  });
});

describe('applyAICommand — attackMove dispatch jitter (Phase 68-B)', () => {
  function spawnPack(
    n: number,
  ): { ids: number[]; w: ReturnType<typeof createWorld> } {
    const w = createWorld();
    const ids: number[] = [];
    for (let i = 0; i < n; i++) {
      // Spread spawn cells so spatial-grid bucketing doesn't influence outcome.
      const m = spawnUnit(w, 'marine', 'player', cellToPx(5 + i, 5));
      ids.push(m.id);
    }
    return { ids, w };
  }

  it('count===1 keeps the raw target on the unit unchanged', () => {
    const { w, ids } = spawnPack(1);
    const cmd: AICommand = {
      type: 'attackMove',
      unitIds: ids,
      target: { x: 800, y: 800 },
    };
    const r = applyAICommand(w, 'player', cmd);
    expect(r.ok).toBe(true);
    const u = w.entities.get(ids[0])!;
    expect(u.command?.type).toBe('attackMove');
    if (u.command?.type === 'attackMove') {
      expect(u.command.target).toEqual({ x: 800, y: 800 });
    }
  });

  it('8-unit attackMove yields 8 distinct per-unit targets', () => {
    const { w, ids } = spawnPack(8);
    const r = applyAICommand(w, 'player', {
      type: 'attackMove',
      unitIds: ids,
      target: { x: 1500, y: 1500 },
    });
    expect(r.ok).toBe(true);
    const seen = new Set<string>();
    for (const id of ids) {
      const u = w.entities.get(id)!;
      expect(u.command?.type).toBe('attackMove');
      if (u.command?.type === 'attackMove') {
        seen.add(`${u.command.target.x.toFixed(3)},${u.command.target.y.toFixed(3)}`);
      }
    }
    expect(seen.size).toBe(8);
  });

  it('8-unit move (non-attack, workers) also jitters per unit', () => {
    // Phase 68-C: bare `move` is rejected for military; spawn workers
    // (still allowed to receive plain move). Jitter contract is identical.
    const w = createWorld();
    const ids: number[] = [];
    for (let i = 0; i < 8; i++) {
      const u = spawnUnit(w, 'worker', 'player', cellToPx(5 + i, 5));
      ids.push(u.id);
    }
    const r = applyAICommand(w, 'player', {
      type: 'move',
      unitIds: ids,
      target: { x: 1500, y: 1500 },
    });
    expect(r.ok).toBe(true);
    const seen = new Set<string>();
    for (const id of ids) {
      const u = w.entities.get(id)!;
      expect(u.command?.type).toBe('move');
      if (u.command?.type === 'move') {
        seen.add(`${u.command.target.x.toFixed(3)},${u.command.target.y.toFixed(3)}`);
      }
    }
    expect(seen.size).toBe(8);
  });

  it('count===3 keeps the raw clamped target (below jitter threshold)', () => {
    const { w, ids } = spawnPack(3);
    const r = applyAICommand(w, 'player', {
      type: 'attackMove',
      unitIds: ids,
      target: { x: 800, y: 800 },
    });
    expect(r.ok).toBe(true);
    for (const id of ids) {
      const u = w.entities.get(id)!;
      if (u.command?.type === 'attackMove') {
        expect(u.command.target).toEqual({ x: 800, y: 800 });
      }
    }
  });
});
