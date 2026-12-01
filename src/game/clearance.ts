import { CELL, GRID_H, GRID_W } from '../types';
import { TILE_DEFS } from './map/tiles';
import type { TileKind } from './map/types';

// Two-pass chamfer distance transform on the terrain layer (water/wall tiles
// only — occupancy is intentionally ignored: clearance is a static property of
// the map, recomputed on tile mutation, not on entity placement).
//
// Output unit: pixels. Each cell's value is the maximum disc radius (centered
// at that cell) that fits without crossing a blocked-tile boundary.
//
// Formula: for chamfer-distance-in-cells `d`, radius_px = floor((d - 0.5) * CELL),
// clamped to [0, 255] so it fits a Uint8 (the pathfinder reads ≥ unit.radius
// which never exceeds the largest-unit radius — currently 14).
//   - d=0 (blocked):              floor(-CELL/2) → clamped to 0
//   - d=1 (4-conn adjacent):      floor(CELL/2) = 8
//   - d=√2 (diagonal-only adjacent): floor(~14.6) = 14 (mild over-estimate;
//     true geometry is ~11.3. Acceptable: chamfer cell-center distances can't
//     model corner-of-tile distance precisely. Tank shaving an isolated
//     diagonal corner is a known minor over-clearance.)
//   - d=2:                        floor(24) = 24
//   - large empty interior:       saturates at 255
const SQRT2 = Math.SQRT2;

// Local index/blocked helpers — duplicated from world.ts to keep clearance.ts
// import-acyclic with world.ts (world calls buildClearance during createWorld).
function idx(cx: number, cy: number): number {
  return cy * GRID_W + cx;
}

function tileBlocked(tiles: readonly TileKind[], cx: number, cy: number): boolean {
  return !TILE_DEFS[tiles[idx(cx, cy)]].walkable;
}

export interface ClearanceInput {
  readonly tiles: readonly TileKind[];
}

export function buildClearance(world: ClearanceInput): Uint8Array {
  const total = GRID_W * GRID_H;
  // Working buffer in cell-distance units; we convert to pixels at the end.
  // Float32 is plenty: max meaningful distance is ~256+256 cells, well under
  // float precision for additions of 1 / SQRT2.
  const dist = new Float32Array(total);
  const SENTINEL = GRID_W + GRID_H; // larger than any reachable chamfer distance
  const tiles = world.tiles;

  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const i = idx(x, y);
      dist[i] = tileBlocked(tiles, x, y) ? 0 : SENTINEL;
    }
  }

  // Forward pass: top-left → bottom-right. Each cell takes min over itself
  // and its already-visited neighbours (left, up, up-left, up-right).
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const i = idx(x, y);
      let d = dist[i];
      if (x > 0) {
        const v = dist[idx(x - 1, y)] + 1;
        if (v < d) d = v;
      }
      if (y > 0) {
        const v = dist[idx(x, y - 1)] + 1;
        if (v < d) d = v;
      }
      if (x > 0 && y > 0) {
        const v = dist[idx(x - 1, y - 1)] + SQRT2;
        if (v < d) d = v;
      }
      if (x < GRID_W - 1 && y > 0) {
        const v = dist[idx(x + 1, y - 1)] + SQRT2;
        if (v < d) d = v;
      }
      dist[i] = d;
    }
  }

  // Backward pass: bottom-right → top-left. Symmetric — right, down, down-right,
  // down-left.
  for (let y = GRID_H - 1; y >= 0; y--) {
    for (let x = GRID_W - 1; x >= 0; x--) {
      const i = idx(x, y);
      let d = dist[i];
      if (x < GRID_W - 1) {
        const v = dist[idx(x + 1, y)] + 1;
        if (v < d) d = v;
      }
      if (y < GRID_H - 1) {
        const v = dist[idx(x, y + 1)] + 1;
        if (v < d) d = v;
      }
      if (x < GRID_W - 1 && y < GRID_H - 1) {
        const v = dist[idx(x + 1, y + 1)] + SQRT2;
        if (v < d) d = v;
      }
      if (x > 0 && y < GRID_H - 1) {
        const v = dist[idx(x - 1, y + 1)] + SQRT2;
        if (v < d) d = v;
      }
      dist[i] = d;
    }
  }

  // Convert chamfer-distance-in-cells to a max-disc-radius-in-pixels.
  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const d = dist[i];
    if (d <= 0) {
      out[i] = 0;
      continue;
    }
    const px = Math.floor((d - 0.5) * CELL);
    if (px <= 0) out[i] = 0;
    else if (px >= 255) out[i] = 255;
    else out[i] = px;
  }
  return out;
}
