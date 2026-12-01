import {
  CELL,
  GRID_H,
  GRID_W,
  type BuildingKind,
  type Entity,
  type EntityId,
  type Team,
  type Vec2,
} from '../types';
import { buildClearance } from './clearance';
import { createIncomeTracker, type IncomeTracker } from './income-tracker';
import { TILE_DEFS } from './map/tiles';
import type { TileKind } from './map/types';
import {
  addEntityToGrid,
  createSpatialGrid,
  removeEntityFromGrid,
  type SpatialGrid,
} from './systems/spatial-grid';

export interface World {
  tickCount: number;
  entities: Map<EntityId, Entity>;
  nextId: number;
  resources: Record<Team, number>;
  gas: Record<Team, number>;
  occupancy: Int32Array;
  // Per-cell tile kind (length = GRID_W * GRID_H). Default 'grass-1' on creation;
  // map presets overwrite via applyMap() at scene load. After writing here,
  // call rebuildClearance() — pathfinding reads the derived arrays below, not
  // this one.
  tiles: TileKind[];
  // Phase 61: per-cell max-disc-radius-in-pixels that fits at this cell's
  // center without crossing a blocked-tile boundary. Recomputed by
  // buildClearance() whenever world.tiles is mutated (createWorld, resetWorld,
  // applyMap, custom-map load). Read by findPath to gate large-radius units
  // out of narrow corridors.
  clearance: Uint8Array;
  // 1 where the tile is walkable, 0 for water. Derived from `tiles` alongside
  // `clearance` (same rebuild points) so A* reads one byte per cell instead of
  // a TILE_DEFS lookup by string key — that lookup was ~12 hash probes per pop.
  walkable: Uint8Array;
  // Bumped by rebuildClearance(); derived terrain caches (reachability
  // regions) compare against it to know when to recompute.
  terrainVersion: number;
  selection: Set<EntityId>;
  placement: { team: Team; buildingKind: BuildingKind } | null;
  attackMode: boolean;
  // Broad-phase spatial index — rebuilt on demand by combat/collision systems.
  // See systems/spatial-grid.ts for invariants on freshness vs lazy fill.
  spatialGrid: SpatialGrid;
  // Phase 54: ids of entities flipped dead this tick (or earlier). Drained by
  // cleanupDead at end-of-tick to remove the entity + release stamped resources
  // without a per-tick full entity scan.
  deathQueue: EntityId[];
  // Phase 68-C: per-team mineral/gas income tracker. Sampled at end of every
  // tick by simulate.runIncomeTrackerSnapshot. Read via incomePerMin() to
  // surface "minerals/min" + "gas/min" in the Commander prompt.
  incomeTracker: IncomeTracker;
}

export function createWorld(): World {
  const occ = new Int32Array(GRID_W * GRID_H);
  occ.fill(-1);
  const tiles: TileKind[] = new Array(GRID_W * GRID_H);
  // Walkable default — preserves existing test semantics where empty grids
  // route freely; presets overwrite at load time.
  for (let i = 0; i < tiles.length; i++) tiles[i] = 'grass-1';
  const clearance = buildClearance({ tiles });
  const walkable = new Uint8Array(GRID_W * GRID_H);
  fillWalkable(walkable, tiles);
  return {
    tickCount: 0,
    entities: new Map(),
    nextId: 1,
    // Computer-player stipend (replaces old Phase 39 250-mineral seed in
    // main.ts): enemy starts with minerals 400 / gas 200 and earns passive
    // income via passiveIncomeSystem (5 mineral/sec; passive gas removed in Phase 68-C). Seeded at
    // createWorld() so any view snapshot taken before main.ts post-init hooks
    // (e.g., agent warmup at tick 0) already sees the correct stipend.
    resources: { player: 500, enemy: 400, neutral: 0 },
    gas: { player: 200, enemy: 200, neutral: 0 },
    occupancy: occ,
    tiles,
    clearance,
    walkable,
    terrainVersion: 0,
    selection: new Set(),
    placement: null,
    attackMode: false,
    spatialGrid: createSpatialGrid(),
    deathQueue: [],
    incomeTracker: createIncomeTracker(),
  };
}

// Phase 61: rebuild the clearance map after a tile mutation. Cheap (~262k
// cell ops at 256²) so callers don't need to be surgical. Mutates
// world.clearance in-place to keep references stable.
export function rebuildClearance(world: World): void {
  fillWalkable(world.walkable, world.tiles);
  world.terrainVersion++;
  const fresh = buildClearance(world);
  if (world.clearance.length === fresh.length) {
    world.clearance.set(fresh);
  } else {
    world.clearance = fresh;
  }
}

function fillWalkable(out: Uint8Array, tiles: readonly TileKind[]): void {
  for (let i = 0; i < out.length; i++) out[i] = TILE_DEFS[tiles[i]].walkable ? 1 : 0;
}

// Pure read of tile walkability — water tiles report blocked, all others walkable.
export function isTileBlocked(world: World, cx: number, cy: number): boolean {
  return !TILE_DEFS[world.tiles[cellIndex(cx, cy)]].walkable;
}

export function cellIndex(cx: number, cy: number): number {
  return cy * GRID_W + cx;
}

export function inBounds(cx: number, cy: number): boolean {
  return cx >= 0 && cy >= 0 && cx < GRID_W && cy < GRID_H;
}

export function isCellBlocked(world: World, cx: number, cy: number): boolean {
  if (!inBounds(cx, cy)) return true;
  if (world.occupancy[cellIndex(cx, cy)] !== -1) return true;
  return isTileBlocked(world, cx, cy);
}

export function setOccupancy(
  world: World,
  cx: number,
  cy: number,
  w: number,
  h: number,
  id: EntityId,
): void {
  for (let y = cy; y < cy + h; y++) {
    for (let x = cx; x < cx + w; x++) {
      if (inBounds(x, y)) world.occupancy[cellIndex(x, y)] = id;
    }
  }
}

export function clearOccupancy(
  world: World,
  cx: number,
  cy: number,
  w: number,
  h: number,
): void {
  for (let y = cy; y < cy + h; y++) {
    for (let x = cx; x < cx + w; x++) {
      if (inBounds(x, y)) world.occupancy[cellIndex(x, y)] = -1;
    }
  }
}

export function pxToCell(p: Vec2): { x: number; y: number } {
  return { x: Math.floor(p.x / CELL), y: Math.floor(p.y / CELL) };
}

export function cellToPx(cx: number, cy: number): Vec2 {
  return { x: cx * CELL + CELL / 2, y: cy * CELL + CELL / 2 };
}

export function addEntity(world: World, e: Omit<Entity, 'id'>): Entity {
  const ent: Entity = { ...e, id: world.nextId++ };
  world.entities.set(ent.id, ent);
  if (
    ent.cellX !== undefined &&
    ent.cellY !== undefined &&
    ent.sizeW &&
    ent.sizeH
  ) {
    setOccupancy(world, ent.cellX, ent.cellY, ent.sizeW, ent.sizeH, ent.id);
  }
  // Phase 54: register the new entity in the spatial grid so broad-phase
  // queries (combat / collision / healing) see it on the very next tick
  // without a full rebuild.
  addEntityToGrid(world, ent);
  return ent;
}

export function removeEntity(world: World, id: EntityId): void {
  const e = world.entities.get(id);
  if (!e) return;
  // Phase 54: unhook from the spatial grid BEFORE we drop the entity from the
  // map — otherwise stale ids linger in buckets and queryRadius keeps
  // returning the dead id until the next rebuild.
  removeEntityFromGrid(world, id);
  if (
    e.cellX !== undefined &&
    e.cellY !== undefined &&
    e.sizeW &&
    e.sizeH
  ) {
    clearOccupancy(world, e.cellX, e.cellY, e.sizeW, e.sizeH);
  }
  world.entities.delete(id);
  world.selection.delete(id);
}

// Phase 54: World mutator that flips `dead` AND records the id in deathQueue
// for cleanupDead to drain. Idempotent — repeated calls on the same id are
// no-ops, so combat scoring or test cleanup can call it without risk of
// double-removal.
export function markDead(world: World, id: EntityId): void {
  const e = world.entities.get(id);
  if (!e) return;
  if (e.dead) return;
  e.dead = true;
  world.deathQueue.push(id);
}

export function findEntitiesByTeam(world: World, team: Team): Entity[] {
  const out: Entity[] = [];
  for (const e of world.entities.values()) if (e.team === team) out.push(e);
  return out;
}

// Phase 53: in-place reset to createWorld() defaults — used when the user picks
// a custom map in the AI-selector modal. Mutates rather than reallocating so
// existing references (game.world, window.__world) stay valid; tiles/entities
// get repainted by the caller right after.
export function resetWorld(world: World): void {
  world.tickCount = 0;
  world.entities.clear();
  world.nextId = 1;
  world.resources.player = 500;
  world.resources.enemy = 400;
  world.resources.neutral = 0;
  world.gas.player = 200;
  world.gas.enemy = 200;
  world.gas.neutral = 0;
  world.occupancy.fill(-1);
  for (let i = 0; i < world.tiles.length; i++) world.tiles[i] = 'grass-1';
  rebuildClearance(world);
  world.selection.clear();
  world.placement = null;
  world.attackMode = false;
  world.spatialGrid = createSpatialGrid();
  world.deathQueue.length = 0;
  world.incomeTracker = createIncomeTracker();
}
