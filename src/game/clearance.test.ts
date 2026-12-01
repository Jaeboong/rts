import { describe, expect, it } from 'vitest';
import { CELL, GRID_W } from '../types';
import { buildClearance } from './clearance';
import { cellIndex, createWorld, type World } from './world';

function blockTile(world: World, cx: number, cy: number): void {
  world.tiles[cellIndex(cx, cy)] = 'water-1';
}

describe('clearance — terrain distance transform', () => {
  it('returns full-grid Uint8Array sized GRID_W * GRID_H', () => {
    const w = createWorld();
    const c = buildClearance(w);
    expect(c).toBeInstanceOf(Uint8Array);
    expect(c.length).toBe(w.tiles.length);
  });

  it('reports a high clearance far from any boundary on an empty map', () => {
    const w = createWorld();
    const c = buildClearance(w);
    // A cell deep in the interior is far enough from the (out-of-bounds is
    // not blocked here — only water/wall tiles count as blocked) edge that
    // the value saturates near the Uint8 ceiling.
    const cx = Math.floor(GRID_W / 2);
    const cy = Math.floor(GRID_W / 2);
    expect(c[cellIndex(cx, cy)]).toBeGreaterThanOrEqual(64);
  });

  it('blocked cells report clearance 0; 4-conn neighbours report CELL/2', () => {
    const w = createWorld();
    blockTile(w, 10, 10);
    const c = buildClearance(w);
    expect(c[cellIndex(10, 10)]).toBe(0);
    expect(c[cellIndex(9, 10)]).toBe(CELL / 2);
    expect(c[cellIndex(11, 10)]).toBe(CELL / 2);
    expect(c[cellIndex(10, 9)]).toBe(CELL / 2);
    expect(c[cellIndex(10, 11)]).toBe(CELL / 2);
  });

  it('a 1-cell-wide corridor leaves only worker-radius clearance', () => {
    const w = createWorld();
    // Two parallel walls along x=4 and x=6, leaving x=5 as a 1-cell wide
    // corridor over rows 2..15.
    for (let y = 2; y <= 15; y++) {
      blockTile(w, 4, y);
      blockTile(w, 6, y);
    }
    const c = buildClearance(w);
    // Mid-corridor cell: both walls are 4-conn adjacent → d=1 → CELL/2 = 8.
    // Worker r=7 fits, marine r=10 / tank r=14 do not.
    const mid = c[cellIndex(5, 8)];
    expect(mid).toBe(CELL / 2);
    expect(mid).toBeGreaterThanOrEqual(7);
    expect(mid).toBeLessThan(10);
  });

  it('a 3-cell-wide corridor admits tank-radius units in the middle', () => {
    const w = createWorld();
    // Walls at x=4 and x=8 — open cells at x=5,6,7 form a 3-wide corridor.
    for (let y = 2; y <= 15; y++) {
      blockTile(w, 4, y);
      blockTile(w, 8, y);
    }
    const c = buildClearance(w);
    // Middle cell (x=6): nearest walls are at distance 2 → d=2 → CELL+CELL/2 = 24.
    // Tank r=14 fits, marine r=10 fits.
    const middle = c[cellIndex(6, 8)];
    expect(middle).toBeGreaterThanOrEqual(CELL);
    expect(middle).toBe(CELL + CELL / 2);
  });

  it('a 2-cell-wide corridor still gives only CELL/2 in every cell', () => {
    // Sanity — there is no truly "interior" cell in a 2-wide corridor; both
    // open columns have a 4-conn-adjacent wall, so chamfer DT correctly
    // reports CELL/2 here. This test pins the documented intent: 2-wide
    // corridors block tanks; 3-wide is the smallest gap they can take.
    const w = createWorld();
    for (let y = 2; y <= 15; y++) {
      blockTile(w, 4, y);
      blockTile(w, 7, y);
    }
    const c = buildClearance(w);
    expect(c[cellIndex(5, 8)]).toBe(CELL / 2);
    expect(c[cellIndex(6, 8)]).toBe(CELL / 2);
  });
});
