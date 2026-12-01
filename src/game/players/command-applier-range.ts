import { CELL, type Entity, type Team } from '../../types';
import type { World } from '../world';

// Phase 68-D: Manhattan distance in CELLS between `node` and the nearest
// fully-built, alive own-team commandCenter. Returns null when no CC exists.
// Both endpoints use top-left cell coords (Entity.cellX/cellY for buildings;
// fall back to floor(pos.x/CELL) for entities that don't have cellX set).
// Manhattan = |dx| + |dy| in cell units — matches production.md's "20 cells"
// rule. Under-construction CCs are excluded so a half-built forward CC can't
// silently authorize cross-map gather while still being a target for `build`.
export function nearestOwnCCManhattanCells(
  world: World,
  team: Team,
  node: Entity,
): number | null {
  const nx = node.cellX ?? Math.floor(node.pos.x / CELL);
  const ny = node.cellY ?? Math.floor(node.pos.y / CELL);
  let best: number | null = null;
  for (const e of world.entities.values()) {
    if (e.kind !== 'commandCenter') continue;
    if (e.team !== team) continue;
    if (e.dead) continue;
    if (e.underConstruction) continue;
    const cx = e.cellX ?? Math.floor(e.pos.x / CELL);
    const cy = e.cellY ?? Math.floor(e.pos.y / CELL);
    const d = Math.abs(nx - cx) + Math.abs(ny - cy);
    if (best === null || d < best) best = d;
  }
  return best;
}
