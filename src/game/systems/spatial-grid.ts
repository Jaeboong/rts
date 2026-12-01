import { CELL, type Entity, type EntityId, type Team } from '../../types';
import type { World } from '../world';

// Bucket size in pixels. 4×CELL = 64px chosen as a balance:
//   - Small enough that high-density combat (50+ units in a brawl) splits into
//     a few buckets rather than one mega-bucket that defeats the point of indexing.
//   - Large enough that buildings (≤5 cells = 80px wide) overlap only ~2-4
//     buckets, keeping insert cost low. CC at 5×5 cells overlaps ~4 buckets.
//   - Marine sightRange = 15*CELL = 240px, so a sight query touches ~5×5=25
//     buckets. Fewer than 1/4 of expected entities → ~10× narrowing vs full scan.
export const BUCKET_PX = 4 * CELL;

// Storage: bucketKey → array of entity ids. Map keys are integer-encoded as
// `bucketY * STRIDE + bucketX` so we don't pay string-hash cost per insert.
// STRIDE must exceed any plausible bucket-x; world is GRID_W * CELL = 2048px
// today and Phase 46 quadruples to 4096px → 64 buckets. STRIDE 4096 fits both.
const STRIDE = 4096;

export interface SpatialGrid {
  // bucketKey → ids that live in that bucket. Maintained incrementally by
  // addEntityToGrid / removeEntityFromGrid / updateEntityInGrid; rebuilt by
  // rebuildSpatialGrid for tests / save-load fallback.
  buckets: Map<number, EntityId[]>;
  // Reverse index: id → bucket-keys it currently occupies. Lets remove/update
  // unhook the id from each prior bucket without a linear scan over `buckets`.
  // INVARIANT: for every id in entityBuckets, every bucketKey in the array has
  // a `buckets` entry that contains the id (and vice versa for live entities).
  entityBuckets: Map<EntityId, number[]>;
  // bucketKey → how many player / enemy entities sit in that bucket, and the
  // team each id was counted under. Lets "any hostile near here?" be answered
  // from bucket counts alone — a marching army otherwise re-scans all of its
  // own members per unit per tick just to learn nobody is hostile.
  playerCounts: Map<number, number>;
  enemyCounts: Map<number, number>;
  entityTeams: Map<EntityId, Team>;
  // Empty hint so consumers can detect "never built" / "freshly cleared" state
  // without iterating buckets. True between createSpatialGrid() and the first
  // insert/rebuild call, AND any time clearSpatialGrid() runs.
  empty: boolean;
}

export function createSpatialGrid(): SpatialGrid {
  return {
    buckets: new Map(),
    entityBuckets: new Map(),
    playerCounts: new Map(),
    enemyCounts: new Map(),
    entityTeams: new Map(),
    empty: true,
  };
}

function bucketKey(bx: number, by: number): number {
  return by * STRIDE + bx;
}

function pxToBucket(px: number): number {
  return Math.floor(px / BUCKET_PX);
}

function clearSpatialGrid(grid: SpatialGrid): void {
  grid.buckets.clear();
  grid.entityBuckets.clear();
  grid.playerCounts.clear();
  grid.enemyCounts.clear();
  grid.entityTeams.clear();
  grid.empty = true;
}

// Compute the bucket-key set for an AABB in pixel space. Inclusive on both
// ends so a unit at the boundary (e.g. exactly 64px) appears in both
// neighbours; broad-phase must over-fetch slightly, never under-fetch.
function computeBucketKeys(
  left: number,
  top: number,
  right: number,
  bottom: number,
): number[] {
  const bx0 = pxToBucket(left);
  const by0 = pxToBucket(top);
  const bx1 = pxToBucket(right);
  const by1 = pxToBucket(bottom);
  const keys: number[] = [];
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      keys.push(bucketKey(bx, by));
    }
  }
  return keys;
}

// Compute entity AABB in pixels. Buildings/resources have explicit cell
// footprint; units use pos ± radius. Mirrors combat.ts entityRect() shape so
// the broad-phase is consistent with the narrow-phase distance check.
function entityAabb(e: Entity): { left: number; top: number; right: number; bottom: number } {
  if (
    e.cellX !== undefined &&
    e.cellY !== undefined &&
    e.sizeW !== undefined &&
    e.sizeH !== undefined
  ) {
    return {
      left: e.cellX * CELL,
      top: e.cellY * CELL,
      right: (e.cellX + e.sizeW) * CELL,
      bottom: (e.cellY + e.sizeH) * CELL,
    };
  }
  const r = e.radius ?? 0;
  return {
    left: e.pos.x - r,
    top: e.pos.y - r,
    right: e.pos.x + r,
    bottom: e.pos.y + r,
  };
}

function arraysEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// Insert a (presumed-fresh) entity into the grid. Idempotent: if the id is
// already tracked we early-return — duplicate ids in the same bucket would
// break collision dedupe (each pair would be processed twice).
export function addEntityToGrid(world: World, e: Entity): void {
  const grid = world.spatialGrid;
  if (grid.entityBuckets.has(e.id)) return;
  const aabb = entityAabb(e);
  const keys = computeBucketKeys(aabb.left, aabb.top, aabb.right, aabb.bottom);
  for (const key of keys) {
    let arr = grid.buckets.get(key);
    if (!arr) {
      arr = [];
      grid.buckets.set(key, arr);
    }
    arr.push(e.id);
  }
  grid.entityBuckets.set(e.id, keys);
  grid.entityTeams.set(e.id, e.team);
  bumpTeamCounts(grid, e.team, keys, 1);
  grid.empty = false;
}

// Remove an entity from every bucket it currently occupies, then drop its
// reverse-index entry. Safe on an unknown id (no-op).
export function removeEntityFromGrid(world: World, id: EntityId): void {
  const grid = world.spatialGrid;
  const keys = grid.entityBuckets.get(id);
  if (!keys) return;
  for (const key of keys) {
    const arr = grid.buckets.get(key);
    if (!arr) continue;
    const idx = arr.indexOf(id);
    if (idx !== -1) {
      // swap-remove keeps the bucket array compact without re-shifting tail;
      // ordering inside a bucket is irrelevant to broad-phase queries.
      arr[idx] = arr[arr.length - 1];
      arr.pop();
    }
    if (arr.length === 0) grid.buckets.delete(key);
  }
  grid.entityBuckets.delete(id);
  const team = grid.entityTeams.get(id);
  if (team !== undefined) {
    bumpTeamCounts(grid, team, keys, -1);
    grid.entityTeams.delete(id);
  }
}

function bumpTeamCounts(
  grid: SpatialGrid,
  team: Team,
  keys: readonly number[],
  delta: number,
): void {
  if (team === 'neutral') return;
  const counts = team === 'player' ? grid.playerCounts : grid.enemyCounts;
  for (const key of keys) {
    const next = (counts.get(key) ?? 0) + delta;
    if (next <= 0) counts.delete(key);
    else counts.set(key, next);
  }
}

// True when some bucket the circle touches holds a non-neutral entity of a
// team other than `team`. Same over-fetch as queryRadius, so a false here
// guarantees queryRadius would return no hostile either.
export function hasOtherTeamNear(
  grid: SpatialGrid,
  team: Team,
  cx: number,
  cy: number,
  radius: number,
): boolean {
  const checkPlayer = team !== 'player' && grid.playerCounts.size > 0;
  const checkEnemy = team !== 'enemy' && grid.enemyCounts.size > 0;
  if (!checkPlayer && !checkEnemy) return false;
  const bx0 = pxToBucket(cx - radius);
  const by0 = pxToBucket(cy - radius);
  const bx1 = pxToBucket(cx + radius);
  const by1 = pxToBucket(cy + radius);
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const key = bucketKey(bx, by);
      if (checkPlayer && grid.playerCounts.has(key)) return true;
      if (checkEnemy && grid.enemyCounts.has(key)) return true;
    }
  }
  return false;
}

// Update an entity's bucket membership after its position changed. If its
// AABB still maps to the same bucket-key set we early-return (the common
// case for sub-bucket moves — most ticks don't cross a 64px boundary).
export function updateEntityInGrid(world: World, e: Entity): void {
  const grid = world.spatialGrid;
  const prev = grid.entityBuckets.get(e.id);
  const aabb = entityAabb(e);
  const next = computeBucketKeys(aabb.left, aabb.top, aabb.right, aabb.bottom);
  if (prev && arraysEqual(prev, next)) return;
  if (prev) removeEntityFromGrid(world, e.id);
  // Don't re-call addEntityToGrid — its idempotency guard would early-return
  // for an entity we just removed-from-but-still-tracked? We removed the
  // reverse index above, so addEntityToGrid is safe to call now.
  addEntityToGrid(world, e);
}

export function rebuildSpatialGrid(world: World): void {
  const grid = world.spatialGrid;
  clearSpatialGrid(grid);
  for (const e of world.entities.values()) {
    if (e.dead) continue;
    addEntityToGrid(world, e);
  }
  grid.empty = world.entities.size === 0;
}

// Lazy entry-point for read-only queries (hasHostileInAttackRange) called many
// times per tick from driveCommands. Phase 54: insert/remove/update is now
// incremental, so the empty flag only flips back to true via clearSpatialGrid
// (resetWorld). If a fresh world has entities but an empty grid (createWorld
// before first addEntity), bootstrap via rebuild to seed entityBuckets.
export function ensureSpatialGrid(world: World): void {
  if (world.spatialGrid.empty && world.entities.size > 0) {
    rebuildSpatialGrid(world);
  }
}

// Broad-phase circle query: returns ids of entities in any bucket overlapping
// the (cx,cy,radius) circle. Caller MUST do its own narrow-phase distance
// check — bucket overlap means "possibly close", not "actually within radius".
//
// The output array may contain duplicates: an entity inserted into multiple
// buckets (a building) shows up once per bucket the query touches. Caller is
// expected to dedupe (e.g., track seen ids in a Set) OR tolerate harmless
// double-checks (combat's narrow-phase check is idempotent on dist & best-id).
export function queryRadius(
  grid: SpatialGrid,
  cx: number,
  cy: number,
  radius: number,
  out: EntityId[],
): void {
  out.length = 0;
  // Clamp lookup to the AABB of the circle, then visit buckets that AABB
  // overlaps. Cheaper than per-bucket circle-vs-rect check; over-fetch is
  // bounded (the circle's AABB is ≤ 4× its area).
  const bx0 = pxToBucket(cx - radius);
  const by0 = pxToBucket(cy - radius);
  const bx1 = pxToBucket(cx + radius);
  const by1 = pxToBucket(cy + radius);
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const key = bucketKey(bx, by);
      const arr = grid.buckets.get(key);
      if (!arr) continue;
      for (const id of arr) out.push(id);
    }
  }
}
