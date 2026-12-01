import { describe, expect, it, vi } from 'vitest';

import { spawnBuilding, spawnUnit } from '../entities';
import { cellToPx, createWorld } from '../world';

import { applyAICommand } from './command-applier';

// Phase 68-C: setRally tests live in their own file to keep
// command-applier.test.ts under the 500-line ceiling. Behaviour is unchanged
// from its previous home — the underlying function moved to
// command-applier-rally.ts but applyAICommand still dispatches to it.

describe('applyAICommand: setRally', () => {
  it('setRally sets the rallyPoint on a producer building', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'enemy', 10, 10);
    const ok = applyAICommand(w, 'enemy', {
      type: 'setRally',
      buildingId: cc.id,
      pos: { x: 200, y: 200 },
    });
    expect(ok.ok).toBe(true);
    expect(cc.rallyPoint).toEqual({ x: 200, y: 200 });
  });

  it('setRally accepts a safe rally with no enemies in range', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // Distant enemy marine — rally well outside attackRange (160px * 1.5 = 240px).
    spawnUnit(w, 'marine', 'enemy', cellToPx(120, 120));
    const ok = applyAICommand(w, 'player', {
      type: 'setRally',
      buildingId: cc.id,
      pos: { x: 200, y: 200 },
    });
    expect(ok.ok).toBe(true);
    expect(cc.rallyPoint).toEqual({ x: 200, y: 200 });
  });

  it('setRally rejects when an enemy marine is within attackRange of the rally', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // Marine attackRange=160px. Place marine 100px from rally → within 160*1.5.
    const marine = spawnUnit(w, 'marine', 'enemy', { x: 700, y: 700 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = applyAICommand(w, 'player', {
      type: 'setRally',
      buildingId: cc.id,
      pos: { x: 700, y: 800 },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain('setRally');
      expect(r.reason).toContain('marine');
      expect(r.reason).toContain(`#${marine.id}`);
      expect(r.reason).toContain('produced units will die en route');
    }
    // Rally must NOT be set when rejected — fresh CC has rallyPoint=null.
    expect(cc.rallyPoint).toBeNull();
    warn.mockRestore();
  });

  it('setRally rejects when an enemy turret covers the rally point', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // Turret attackRange = 12*16 = 192px. Place turret 100px from rally.
    const turret = spawnBuilding(w, 'turret', 'enemy', 50, 50);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = applyAICommand(w, 'player', {
      type: 'setRally',
      buildingId: cc.id,
      pos: { x: turret.pos.x + 100, y: turret.pos.y },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain('turret');
      expect(r.reason).toContain(`#${turret.id}`);
    }
    warn.mockRestore();
  });

  it('setRally accepts a rally next to an enemy worker (no attackRange)', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // Worker has no attackRange — must NOT trigger rally rejection.
    spawnUnit(w, 'worker', 'enemy', { x: 700, y: 700 });
    const ok = applyAICommand(w, 'player', {
      type: 'setRally',
      buildingId: cc.id,
      pos: { x: 705, y: 705 },
    });
    expect(ok.ok).toBe(true);
    expect(cc.rallyPoint).toEqual({ x: 705, y: 705 });
  });

  it('setRally accepts a rally next to an enemy CC (no attackRange)', () => {
    const w = createWorld();
    const myCc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // Enemy CC has no weapon. (Turret-defended bases trigger via the turret entity.)
    const enemyCc = spawnBuilding(w, 'commandCenter', 'enemy', 50, 50);
    const ok = applyAICommand(w, 'player', {
      type: 'setRally',
      buildingId: myCc.id,
      pos: { x: enemyCc.pos.x + 30, y: enemyCc.pos.y + 30 },
    });
    expect(ok.ok).toBe(true);
  });
});
