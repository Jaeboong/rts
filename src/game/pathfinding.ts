import { CELL, GRID_H, GRID_W, type Vec2 } from '../types';
import { isTerrainReachable } from './reachability';
import { inBounds, type World } from './world';

export interface PathReq {
  fromCell: { x: number; y: number };
  toCell: { x: number; y: number };
}

export const findPathStats = { lastVisited: 0, lastSucceeded: false };

// Worst-case 256² grid scan ≈ 80k pops (~73ms freeze measured on an unreachable
// target). Cap bounds a single findPath call to roughly a third of that. Sized
// at ~3× the largest measured *reachable* pop count (10,681 across the existing
// AI-vs-AI sim tests, where a unit pathing across the full map through a dense
// obstacle field hits the upper end) so the cap stays a safety net — reachable
// paths under realistic obstacle density are unaffected. Lowering this further
// risks aborting legitimate cross-map paths; if perf demands a tighter bound,
// instrument first to confirm reachable maxima haven't grown.
export const FIND_PATH_MAX_VISIT = 30000;

// Orthogonals first (k < 4), then diagonals — the search relies on that split.
const NEIGHBOR_DX = [1, -1, 0, 0, 1, 1, -1, -1];
const NEIGHBOR_DY = [0, 0, 1, -1, 1, -1, 1, -1];

// Module-scope pooled buffers for A*. JS is single-threaded and findPath does
// not recurse / yield mid-call, so reuse is safe. Lazy-allocate on first use
// AND on grid-size change (Phase 46 quadruples GRID_W*GRID_H, and tests can
// also call findPath before any actual ticks). 256² grid → ~1MB per call
// without pooling; reuse drops that to a fixed 1MB resident.
//
// Generation-counter reset: rather than .fill()-ing every buffer on each
// call (~262k writes at 256²), we stamp a u32 `generation` per visited cell.
// A cell's gScore/cameFrom/visited are only valid when
// gens[i] === currentGen; otherwise they're treated as Infinity / -1 / 0.
// Fresh `Uint32Array` is zero-initialized, so any non-zero `currentGen` makes
// every cell read as "stale" without an explicit clear. Overflow at 2^32
// generations is years of solid play; ignore.
let poolGScore: Float32Array | null = null;
let poolCameFrom: Int32Array | null = null;
let poolVisited: Uint8Array | null = null;
let poolGens: Uint32Array | null = null;
let currentGen = 0;

function ensureBuffers(total: number): {
  gScore: Float32Array;
  cameFrom: Int32Array;
  visited: Uint8Array;
  gens: Uint32Array;
} {
  if (!poolGScore || poolGScore.length !== total) {
    poolGScore = new Float32Array(total);
    poolCameFrom = new Int32Array(total);
    poolVisited = new Uint8Array(total);
    poolGens = new Uint32Array(total);
    // currentGen is intentionally NOT reset on realloc: a fresh gens array is
    // all 0, and currentGen will be ≥ 1 after the first findPath call below
    // (or already >0 here on re-alloc), so every cell reads as stale anyway.
  }
  return {
    gScore: poolGScore,
    cameFrom: poolCameFrom!,
    visited: poolVisited!,
    gens: poolGens!,
  };
}

/**
 * A* on the grid. Returns waypoints in pixel coords (cell centers), excluding
 * the start cell and including the goal. Returns null if no path.
 *
 * `ignoreId`: an entity id whose occupancy is treated as walkable (so a unit
 * trying to reach a building that is itself the destination, or assist a
 * construction site, is not blocked by that target).
 *
 * `unitRadius` (Phase 61): when > 0, neighbour cells whose precomputed
 * `world.clearance` value is below this radius are rejected. The start cell is
 * never checked (a unit may be standing in a sub-clearance cell — e.g. on a
 * footprint after a build cancel — and must be allowed to step out). The goal
 * cell IS checked, so a path-into-a-tight-corridor command returns null and
 * the caller can fall back.
 */
export function findPath(
  world: World,
  fromCellX: number,
  fromCellY: number,
  toCellX: number,
  toCellY: number,
  ignoreId: number = -1,
  unitRadius: number = 0,
): Vec2[] | null {
  if (!inBounds(toCellX, toCellY)) {
    findPathStats.lastVisited = 0;
    findPathStats.lastSucceeded = false;
    return null;
  }

  if (fromCellX === toCellX && fromCellY === toCellY) {
    findPathStats.lastVisited = 0;
    findPathStats.lastSucceeded = true;
    return [];
  }

  const total = GRID_W * GRID_H;
  const goalIdx = toCellY * GRID_W + toCellX;
  const walkable = world.walkable;
  const clearance = world.clearance;
  const occupancy = world.occupancy;

  // A goal that can never be reached — water, narrower than this unit, or in
  // a different terrain region — used to flood every reachable cell up to
  // FIND_PATH_MAX_VISIT before returning null. Same answer, zero pops.
  if (
    walkable[goalIdx] === 0 ||
    (unitRadius > 0 && clearance[goalIdx] < unitRadius) ||
    !isTerrainReachable(world, fromCellX, fromCellY, toCellX, toCellY, unitRadius)
  ) {
    findPathStats.lastVisited = 0;
    findPathStats.lastSucceeded = false;
    return null;
  }

  const buffers = ensureBuffers(total);
  const { gScore, cameFrom, visited, gens } = buffers;
  // Bump generation instead of .fill()-ing all buffers (~262k writes at
  // 256²). Any cell where gens[i] !== gen is implicitly "fresh" — its stored
  // gScore/cameFrom/visited values are stale and must be ignored.
  currentGen++;
  const gen = currentGen;

  const startIdx = fromCellY * GRID_W + fromCellX;

  gens[startIdx] = gen;
  gScore[startIdx] = 0;
  visited[startIdx] = 0;
  cameFrom[startIdx] = -1;

  heapSize = 0;
  heapPush(startIdx, heuristic(fromCellX, fromCellY, toCellX, toCellY));

  let visitedCount = 0;
  while (heapSize > 0) {
    const current = heapPop();
    visitedCount++;
    if (visitedCount > FIND_PATH_MAX_VISIT) break;
    if (current === goalIdx) {
      findPathStats.lastVisited = visitedCount;
      findPathStats.lastSucceeded = true;
      return reconstruct(cameFrom, gens, gen, current, fromCellX, fromCellY);
    }
    // Lazy deletion: a cell re-pushed with a better g leaves its older heap
    // entry behind; skip it when it surfaces.
    if (visited[current]) continue;
    visited[current] = 1;

    const cx = current % GRID_W;
    const cy = (current - cx) / GRID_W;
    const currentG = gScore[current];

    for (let k = 0; k < 8; k++) {
      const dx = NEIGHBOR_DX[k];
      const dy = NEIGHBOR_DY[k];
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= GRID_W || ny >= GRID_H) continue;
      const nIdx = ny * GRID_W + nx;
      // Tile-level blockers (water, walls/hills) are absolute — no goal-cell
      // exception. Otherwise units could be commanded into water by clicking
      // there since the goal cell would bypass the block check.
      if (walkable[nIdx] === 0) continue;
      // Phase 61: unit-radius clearance check on neighbours (start is naturally
      // exempt — only neighbours of popped cells are tested, and the start is
      // pushed without clearance gating). Goal cell is included; the caller
      // gets null if the goal sits in a sub-clearance cell.
      if (unitRadius > 0 && clearance[nIdx] < unitRadius) continue;
      const occ = occupancy[nIdx];
      // Occupancy blockers (buildings, minerals) get the goal/ignore exception
      // so attacks can target a building's cell directly.
      if (occ !== -1 && occ !== ignoreId && nIdx !== goalIdx) continue;
      // Diagonal: don't cut corners. Both orthogonal side cells are in bounds
      // whenever the diagonal neighbour is.
      if (k >= 4) {
        const sideA = cy * GRID_W + nx;
        const sideB = ny * GRID_W + cx;
        if (
          occupancy[sideA] !== -1 ||
          occupancy[sideB] !== -1 ||
          walkable[sideA] === 0 ||
          walkable[sideB] === 0
        ) {
          continue;
        }
      }
      // fround: gScore is a Float32Array, so an unrounded double here can
      // compare below its own stored value and make an equal-cost route look
      // like an improvement — the cell is then re-opened and re-expanded.
      const tentative = Math.fround(currentG + (k >= 4 ? Math.SQRT2 : 1));
      // Existing gScore[nIdx] only valid if stamped this gen; otherwise treat
      // as Infinity so the first visit always writes through.
      if (gens[nIdx] === gen && tentative >= gScore[nIdx]) continue;
      // Stamp gen + clear stale visited bit so this neighbor is poppable
      // even if it carried visited=1 from a prior search.
      gens[nIdx] = gen;
      visited[nIdx] = 0;
      cameFrom[nIdx] = current;
      gScore[nIdx] = tentative;
      heapPush(nIdx, tentative + heuristic(nx, ny, toCellX, toCellY));
    }
  }
  findPathStats.lastVisited = visitedCount;
  findPathStats.lastSucceeded = false;
  return null;
}

// Octile distance, nudged up by 1/512. On open ground plain octile leaves a
// huge plateau of equal-f cells that A* pops one by one; the nudge makes it
// prefer cells nearer the goal among ties (≈18× fewer pops on a cross-map
// move) at the cost of paths at most ~0.2% longer than optimal.
const HEURISTIC_TIE_BREAK = 1 + 1 / 512;

function heuristic(ax: number, ay: number, bx: number, by: number): number {
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  return HEURISTIC_TIE_BREAK * (Math.SQRT2 * Math.min(dx, dy) + Math.abs(dx - dy));
}

function reconstruct(
  cameFrom: Int32Array,
  gens: Uint32Array,
  gen: number,
  goal: number,
  fromCellX: number,
  fromCellY: number,
): Vec2[] {
  const path: Vec2[] = [];
  let cur = goal;
  while (cur !== -1) {
    const cx = cur % GRID_W;
    const cy = Math.floor(cur / GRID_W);
    if (cx === fromCellX && cy === fromCellY) break;
    path.push({ x: cx * CELL + CELL / 2, y: cy * CELL + CELL / 2 });
    // cameFrom[cur] only valid if stamped this gen; defensive — the search
    // only follows back-pointers it just wrote, so this should always hold.
    if (gens[cur] !== gen) break;
    cur = cameFrom[cur];
  }
  path.reverse();
  return path;
}

// Pooled binary min-heap over parallel typed arrays. One search at a time
// (see the pooling note above), so module scope is safe. Entries can exceed
// the cell count because improved cells are re-pushed, hence the grow path.
let heapCells = new Int32Array(4096);
let heapPrio = new Float32Array(4096);
let heapSize = 0;

function heapPush(cell: number, priority: number): void {
  if (heapSize === heapCells.length) {
    const cells = new Int32Array(heapSize * 2);
    const prio = new Float32Array(heapSize * 2);
    cells.set(heapCells);
    prio.set(heapPrio);
    heapCells = cells;
    heapPrio = prio;
  }
  let i = heapSize++;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (heapPrio[parent] <= priority) break;
    heapCells[i] = heapCells[parent];
    heapPrio[i] = heapPrio[parent];
    i = parent;
  }
  heapCells[i] = cell;
  heapPrio[i] = priority;
}

function heapPop(): number {
  const top = heapCells[0];
  heapSize--;
  if (heapSize > 0) {
    const cell = heapCells[heapSize];
    const priority = heapPrio[heapSize];
    let i = 0;
    for (;;) {
      let child = i * 2 + 1;
      if (child >= heapSize) break;
      if (child + 1 < heapSize && heapPrio[child + 1] < heapPrio[child]) child++;
      if (heapPrio[child] >= priority) break;
      heapCells[i] = heapCells[child];
      heapPrio[i] = heapPrio[child];
      i = child;
    }
    heapCells[i] = cell;
    heapPrio[i] = priority;
  }
  return top;
}
