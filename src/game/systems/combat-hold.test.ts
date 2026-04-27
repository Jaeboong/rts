import { beforeEach, describe, expect, it } from 'vitest';

import { spawnUnit } from '../entities';
import { cellToPx, createWorld } from '../world';
import { combatSystem } from './combat';
import { movementSystem, resetRepathTimers } from './movement';

const DT = 1 / 20;

// repathTimer is module-level shared state; isolate tests so prior chase requests
// don't suppress fresh shouldRepath() calls in the next scenario.
beforeEach(() => {
  resetRepathTimers();
});

describe('Phase 56-A combatHold (path-preserving in-range halt)', () => {
  it('marine in attackRange of live target → combatHold=true, path preserved', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    const e = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(15, 10));
    // Pre-build a path so we can prove the halt no longer nulls it.
    const stubPath = [cellToPx(20, 10)];
    m.path = stubPath;
    m.pathTargetCell = { x: 20, y: 10 };

    combatSystem(w, DT);

    expect(m.combatHold).toBe(true);
    expect(m.path).toBe(stubPath);
    expect(m.attackTargetId).toBe(e.id);
  });

  it('marine out of attackRange of sighted target → combatHold=false, path preserved', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    // 12 cells apart — sighted (sight=15) but outside attackRange (10).
    const e = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(22, 10));
    const stubPath = [cellToPx(22, 10)];
    m.path = stubPath;
    m.pathTargetCell = { x: 22, y: 10 };

    combatSystem(w, DT);

    expect(m.combatHold).toBeFalsy();
    // Path may have been refreshed via isPathStale, but must remain non-null.
    expect(m.path).not.toBeNull();
    expect(m.attackTargetId).toBe(e.id);
  });

  it('attack-command target death clears command but keeps path', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    const e = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(15, 10));
    m.command = { type: 'attack', targetId: e.id };
    // Seed a path as if marine were walking toward target's last position.
    const stubPath = [cellToPx(15, 10)];
    m.path = stubPath;
    m.pathTargetCell = { x: 15, y: 10 };

    // Kill target outright.
    e.hp = 0;
    e.dead = true;

    combatSystem(w, DT);

    expect(m.command).toBeNull();
    expect(m.attackTargetId).toBeNull();
    expect(m.path).toBe(stubPath);
    expect(m.combatHold).toBeFalsy();
  });

  it('combatHold cleared when target dies (target was in range)', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    const e = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(15, 10));

    // Tick 1: in range, holds.
    combatSystem(w, DT);
    expect(m.combatHold).toBe(true);

    // Kill target between ticks.
    e.hp = 0;
    e.dead = true;

    // Tick 2: target gone → hold released.
    combatSystem(w, DT);
    expect(m.combatHold).toBe(false);
    expect(m.attackTargetId).toBeNull();
  });

  it('movementSystem skips entities flagged combatHold', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    // Path heading east; without combatHold movement would consume it.
    m.path = [cellToPx(20, 10)];
    m.pathTargetCell = { x: 20, y: 10 };
    m.combatHold = true;
    const startX = m.pos.x;

    movementSystem(w, DT);

    expect(m.pos.x).toBe(startX);
    // Path retained — gated, not consumed.
    expect(m.path).not.toBeNull();
    expect((m.path ?? []).length).toBeGreaterThan(0);
  });

  it("plain 'move' command bypasses combatHold even when target in attackRange", () => {
    // Regression: 56-A pinned units in range regardless of command, so a user-
    // issued move couldn't break the hold. Engage modes (attack / attackMove /
    // no-command auto-engage) still hold; explicit move walks through.
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(15, 10));
    m.command = { type: 'move', target: cellToPx(30, 10) };
    m.path = [cellToPx(30, 10)];
    m.pathTargetCell = { x: 30, y: 10 };

    combatSystem(w, DT);

    expect(m.combatHold).toBe(false);
    expect(m.path).not.toBeNull();
  });
});

describe('Phase 56-C combat repath under attackMove (active chase)', () => {
  it('attackMove + sighted target out of attackRange → combat repaths toward target.pos', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    // 12 cells away — sighted (sight=15) but outside attackRange (10).
    const e = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(22, 10));
    m.command = { type: 'attackMove', target: cellToPx(50, 10) };
    // Spawn defaults already leave path/pathTargetCell undefined; isPathStale
    // trips on the first tick because path is empty.

    combatSystem(w, DT);

    // Combat saw the chase target and requested a path toward it.
    expect(m.attackTargetId).toBe(e.id);
    expect(m.path).not.toBeNull();
    expect((m.path ?? []).length).toBeGreaterThan(0);
    // pathTargetCell aimed at the target's cell (22,10), not the attackMove
    // command's target (50,10). Without 56-C combat would skip this repath.
    const aim = m.pathTargetCell;
    if (!aim) throw new Error('expected pathTargetCell after combat repath');
    expect(aim.x).toBe(22);
    expect(aim.y).toBe(10);
  });

  it("plain 'move' command does NOT trigger combat chase repath (control)", () => {
    // Sanity check: move is intentionally walk-straight. Only attackMove and
    // no-command engage repath toward the chase target.
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(22, 10));
    m.command = { type: 'move', target: cellToPx(50, 10) };
    // Path/pathTargetCell start undefined from spawn.

    combatSystem(w, DT);

    // No chase repath — combat path stays null. driveCommands (not exercised
    // here) is what ultimately requests the cmd.target path.
    expect(m.path).toBeNull();
  });

  it('attackMove + target IN attackRange → combatHold true, no chase repath', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    const e = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(15, 10));
    m.command = { type: 'attackMove', target: cellToPx(50, 10) };
    const stubPath = [cellToPx(50, 10)];
    m.path = stubPath;
    m.pathTargetCell = { x: 50, y: 10 };

    combatSystem(w, DT);

    expect(m.combatHold).toBe(true);
    expect(m.attackTargetId).toBe(e.id);
    // Path preserved (in-range branch doesn't repath).
    expect(m.path).toBe(stubPath);
  });
});
