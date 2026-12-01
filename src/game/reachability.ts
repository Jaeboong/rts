import { GRID_H, GRID_W } from '../types';
import type { World } from './world';

// Static-terrain connected components, one labelling per unit radius. A* asks
// "can this goal be reached at all?" before searching: a goal on an island (or
// behind a corridor too narrow for this unit) used to flood every reachable
// cell up to FIND_PATH_MAX_VISIT before giving up — the "cap-fire" spike.
//
// Occupancy (buildings, minerals) is deliberately ignored: it changes at
// runtime and ignoring it only ever merges regions, so a "different region"
// answer is always a true negative. A goal sealed off purely by buildings
// still falls through to the capped search.

interface RegionCache {
  terrainVersion: number;
  byRadius: Map<number, Int32Array>;
}

const caches = new WeakMap<World, RegionCache>();

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];

let stack = new Int32Array(1024);

function passable(world: World, idx: number, unitRadius: number): boolean {
  return world.walkable[idx] === 1 && (unitRadius <= 0 || world.clearance[idx] >= unitRadius);
}

function buildRegions(world: World, unitRadius: number): Int32Array {
  const total = GRID_W * GRID_H;
  const labels = new Int32Array(total);
  const walkable = world.walkable;
  if (stack.length < total) stack = new Int32Array(total);
  let next = 0;
  for (let seed = 0; seed < total; seed++) {
    if (labels[seed] !== 0 || !passable(world, seed, unitRadius)) continue;
    next++;
    labels[seed] = next;
    let top = 0;
    stack[top++] = seed;
    while (top > 0) {
      const cur = stack[--top];
      const cx = cur % GRID_W;
      const cy = (cur - cx) / GRID_W;
      for (let k = 0; k < 8; k++) {
        const nx = cx + DX[k];
        const ny = cy + DY[k];
        if (nx < 0 || ny < 0 || nx >= GRID_W || ny >= GRID_H) continue;
        const nIdx = ny * GRID_W + nx;
        if (labels[nIdx] !== 0 || !passable(world, nIdx, unitRadius)) continue;
        // Same no-corner-cutting rule as A*, tiles only.
        if (k >= 4 && (walkable[cy * GRID_W + nx] === 0 || walkable[ny * GRID_W + cx] === 0)) {
          continue;
        }
        labels[nIdx] = next;
        stack[top++] = nIdx;
      }
    }
  }
  return labels;
}

function regionsFor(world: World, unitRadius: number): Int32Array {
  let cache = caches.get(world);
  if (!cache || cache.terrainVersion !== world.terrainVersion) {
    cache = { terrainVersion: world.terrainVersion, byRadius: new Map() };
    caches.set(world, cache);
  }
  let labels = cache.byRadius.get(unitRadius);
  if (!labels) {
    labels = buildRegions(world, unitRadius);
    cache.byRadius.set(unitRadius, labels);
  }
  return labels;
}

/**
 * False only when terrain alone proves no path exists for a unit of this
 * radius. The start cell is exempt from the clearance gate in A* (a unit may
 * be standing somewhere too tight and must be able to step out), so the start
 * counts as connected to whichever regions its neighbours belong to.
 */
export function isTerrainReachable(
  world: World,
  fromCellX: number,
  fromCellY: number,
  toCellX: number,
  toCellY: number,
  unitRadius: number,
): boolean {
  const labels = regionsFor(world, unitRadius);
  const goalLabel = labels[toCellY * GRID_W + toCellX];
  if (goalLabel === 0) return false;
  if (labels[fromCellY * GRID_W + fromCellX] === goalLabel) return true;
  for (let k = 0; k < 8; k++) {
    const nx = fromCellX + DX[k];
    const ny = fromCellY + DY[k];
    if (nx < 0 || ny < 0 || nx >= GRID_W || ny >= GRID_H) continue;
    if (labels[ny * GRID_W + nx] === goalLabel) return true;
  }
  return false;
}
