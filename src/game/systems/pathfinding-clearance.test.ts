import { describe, expect, it } from 'vitest';
import { GRID_W } from '../../types';
import { findPath } from '../pathfinding';
import { cellIndex, createWorld, rebuildClearance, type World } from '../world';

function blockTile(world: World, cx: number, cy: number): void {
  world.tiles[cellIndex(cx, cy)] = 'water-1';
}

// Wall a full row across the entire grid width except for a contiguous
// open span. Anything else is sealed — so the only way from y<row to y>row
// is through that gap.
function sealRowExcept(
  world: World,
  row: number,
  gapMinX: number,
  gapMaxX: number,
): void {
  for (let x = 0; x < GRID_W; x++) {
    if (x >= gapMinX && x <= gapMaxX) continue;
    blockTile(world, x, row);
  }
}

describe('findPath — unitRadius clearance gating', () => {
  it('refuses a 1-cell-wide corridor for a tank-radius unit', () => {
    const w = createWorld();
    // Full-width wall at rows 5..15 with a single 1-cell-wide gap at x=10.
    // No detour exists; tank (r=14) must reject the path.
    for (let y = 5; y <= 15; y++) {
      sealRowExcept(w, y, 10, 10);
    }
    rebuildClearance(w);
    const path = findPath(w, 10, 0, 10, 20, -1, 14);
    expect(path).toBeNull();
  });

  it('lets a worker-radius unit walk a 1-cell-wide corridor', () => {
    const w = createWorld();
    for (let y = 5; y <= 15; y++) {
      sealRowExcept(w, y, 10, 10);
    }
    rebuildClearance(w);
    const path = findPath(w, 10, 0, 10, 20, -1, 7);
    expect(path).not.toBeNull();
  });

  it('lets a tank-radius unit traverse a 3-cell-wide corridor', () => {
    const w = createWorld();
    // Full-width wall with a 3-wide gap at x=9..11. Middle column (x=10)
    // has clearance CELL+CELL/2 = 24 ≥ 14.
    for (let y = 5; y <= 15; y++) {
      sealRowExcept(w, y, 9, 11);
    }
    rebuildClearance(w);
    const path = findPath(w, 10, 0, 10, 20, -1, 14);
    expect(path).not.toBeNull();
  });

  it('exempts the start cell from the clearance check', () => {
    // Tank starts in a sub-clearance cell (one corridor row over from
    // a wall) but the goal is in open space and the path can exit
    // through cells that satisfy the radius. A* must not reject the
    // start itself.
    const w = createWorld();
    // Single isolated blocked cell so its 4-conn neighbour has clearance 8
    // (sub-tank). Surroundings stay open so the unit has somewhere to walk.
    blockTile(w, 30, 30);
    rebuildClearance(w);
    // Sanity: start is the sub-clearance cell.
    expect(w.clearance[cellIndex(31, 30)]).toBe(8);
    // Goal far enough away that the chosen route only crosses high-clearance
    // cells (the open interior of the map).
    const path = findPath(w, 31, 30, 60, 60, -1, 14);
    expect(path).not.toBeNull();
  });
});
