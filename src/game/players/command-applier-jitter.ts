import type { EntityId, Vec2 } from '../../types';

/**
 * Phase 68-B — per-unit jitter spread radius. Without this, an attackMove on a
 * large group of units stacks them onto a single pixel target and they march
 * in a single-file column (the "sausage of doom"). Jitter spreads the group
 * across a small ring so they fan out at the destination. Deterministic by
 * unitId so repeated invocations produce identical paths (replay friendly).
 *
 * Threshold: count >= MIN_GROUP_FOR_JITTER. Single-unit and tiny squads keep
 * the raw target so a precision-targeted command (one tank on a depot) isn't
 * shifted off-axis. 4 is the smallest group where stacking starts to matter
 * in playtests; below that the per-unit ORCA solver already de-stacks them.
 */
const MIN_GROUP_FOR_JITTER = 4;

// Distances chosen so the spread ring is roughly half a cell to 1.5 cells
// (CELL = 16 px). 8/16/24 px lets units fan over ~3 cells of diameter, which
// is enough that ORCA can immediately separate them once they arrive.
const JITTER_RING_STEPS = 8;
const JITTER_DIST_BASE = 8;
const JITTER_DIST_STEP = 8;
const JITTER_DIST_MOD = 3;

/**
 * Phase 68-B — deterministic per-unit jitter for group attackMove/move
 * commands. Picks an offset on a small ring keyed by unitId so units arrive
 * spread out instead of stacked. The result may land on a blocked cell;
 * downstream pathfinding (`requestPath`) accepts coords that snap to the
 * nearest walkable cell via its A* fallback, so we don't pre-validate here.
 */
export function jitterTarget(
  target: Vec2,
  unitId: EntityId,
  count: number,
): Vec2 {
  if (count < MIN_GROUP_FOR_JITTER) return { x: target.x, y: target.y };
  const ring = (unitId % JITTER_RING_STEPS) * (Math.PI / 4);
  const dist = JITTER_DIST_BASE + (unitId % JITTER_DIST_MOD) * JITTER_DIST_STEP;
  return {
    x: target.x + Math.cos(ring) * dist,
    y: target.y + Math.sin(ring) * dist,
  };
}
