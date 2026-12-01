import { describe, expect, it } from 'vitest';

import { spawnUnit } from '../entities';
import { cellToPx, createWorld } from '../world';
import { autoRetreatSystem } from './auto-retreat';

/**
 * Phase 68-B — auto-retreat system. Verifies the unit-flag contract:
 *   - hp ≥ threshold → no command issued, no flag set
 *   - hp < threshold AND not yet triggered → move command toward retreatPos
 *   - hp still below + already triggered → idempotent, do NOT re-issue
 *   - hp recovers above → flag clears (re-armed)
 *   - missing autoRetreatHpPct or retreatPos → ignored entirely
 */

describe('autoRetreatSystem', () => {
  it('issues a move command toward retreatPos when hp drops below threshold', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(20, 20));
    const retreatPos = cellToPx(5, 5);
    m.autoRetreatHpPct = 0.5;
    m.retreatPos = { x: retreatPos.x, y: retreatPos.y };
    // marine hpMax=60 → hp=20 → 20/60 ≈ 0.33 < 0.5
    m.hp = 20;

    autoRetreatSystem(w);

    expect(m.command).toEqual({
      type: 'move',
      target: { x: retreatPos.x, y: retreatPos.y },
    });
    expect(m.autoRetreatTriggered).toBe(true);
    expect(m.attackTargetId).toBeNull();
  });

  it('does nothing when hp is at/above the threshold', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(20, 20));
    const retreatPos = cellToPx(5, 5);
    m.autoRetreatHpPct = 0.5;
    m.retreatPos = { x: retreatPos.x, y: retreatPos.y };
    // marine hpMax=60; pick hp=45 → 0.75 ≥ 0.5
    m.hp = 45;
    const beforeCommand = m.command;

    autoRetreatSystem(w);

    expect(m.command).toBe(beforeCommand);
    expect(m.autoRetreatTriggered).toBeFalsy();
  });

  it('is idempotent — second call does not re-issue when already triggered', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(20, 20));
    m.autoRetreatHpPct = 0.5;
    m.retreatPos = { x: 100, y: 100 };
    m.hp = 10;

    autoRetreatSystem(w);
    expect(m.autoRetreatTriggered).toBe(true);
    const firstCommandRef = m.command;

    // Mutate command reference so a re-issue would be visible.
    m.command = { type: 'move', target: { x: 999, y: 999 } };
    autoRetreatSystem(w);

    // Triggered flag still set; the system should NOT clobber the new
    // command we just set (it leaves it alone).
    expect(m.command).toEqual({ type: 'move', target: { x: 999, y: 999 } });
    expect(m.autoRetreatTriggered).toBe(true);
    void firstCommandRef;
  });

  it('clears the trigger when hp recovers above threshold so future drops re-arm', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(20, 20));
    m.autoRetreatHpPct = 0.5;
    m.retreatPos = { x: 100, y: 100 };
    m.hp = 10;

    autoRetreatSystem(w);
    expect(m.autoRetreatTriggered).toBe(true);

    // Heal back above threshold (marine hpMax=60).
    m.hp = 50;
    autoRetreatSystem(w);
    expect(m.autoRetreatTriggered).toBe(false);

    // Drop again — should re-issue.
    m.hp = 5;
    m.command = null;
    autoRetreatSystem(w);
    expect(m.command).toEqual({
      type: 'move',
      target: { x: 100, y: 100 },
    });
    expect(m.autoRetreatTriggered).toBe(true);
  });

  it('skips entities without autoRetreatHpPct (default off)', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(20, 20));
    m.hp = 1;
    m.command = null;

    autoRetreatSystem(w);

    expect(m.command).toBeNull();
    expect(m.autoRetreatTriggered).toBeFalsy();
  });

  it('skips entities with autoRetreatHpPct but no retreatPos', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(20, 20));
    m.autoRetreatHpPct = 0.5;
    m.hp = 1;
    m.command = null;

    autoRetreatSystem(w);

    expect(m.command).toBeNull();
    expect(m.autoRetreatTriggered).toBeFalsy();
  });

  it('treats an in-flight retreat move (within 2 cells of retreatPos) as already retreating', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(20, 20));
    m.autoRetreatHpPct = 0.5;
    m.retreatPos = { x: 100, y: 100 };
    m.hp = 10;
    // Pre-existing move command to a point ~16 px (1 cell) off the retreat
    // pos. Should NOT be clobbered; flag set instead.
    m.command = { type: 'move', target: { x: 110, y: 110 } };

    autoRetreatSystem(w);

    expect(m.command).toEqual({ type: 'move', target: { x: 110, y: 110 } });
    expect(m.autoRetreatTriggered).toBe(true);
  });

  it('skips dead entities', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(20, 20));
    m.autoRetreatHpPct = 0.5;
    m.retreatPos = { x: 100, y: 100 };
    m.hp = 0;
    m.dead = true;

    autoRetreatSystem(w);

    expect(m.autoRetreatTriggered).toBeFalsy();
  });
});
