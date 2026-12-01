import { beforeEach, describe, expect, it } from 'vitest';

import { GRID_W } from '../types';
import { spawnBuilding, spawnUnit } from './entities';
import { findPath, findPathStats } from './pathfinding';
import { isTerrainReachable } from './reachability';
import { runTick } from './simulate';
import { runHealingSystem } from './systems/healing';
import { requestPathToPoint, resetRepathTimers } from './systems/movement';
import { hasOtherTeamNear } from './systems/spatial-grid';
import { cellIndex, cellToPx, createWorld, rebuildClearance, type World } from './world';

function wallRow(world: World, row: number): void {
  for (let x = 0; x < GRID_W; x++) world.tiles[cellIndex(x, row)] = 'water-1';
  rebuildClearance(world);
}

beforeEach(() => {
  resetRepathTimers();
});

describe('findPath search effort', () => {
  it('crosses open ground in about one pop per path cell', () => {
    const w = createWorld();
    const path = findPath(w, 10, 10, 200, 130);
    expect(path).not.toBeNull();
    // Without heuristic tie-breaking this search popped thousands of
    // equal-f cells; the path itself is 190 cells long.
    expect(findPathStats.lastVisited).toBeLessThan(400);
  });

  it('does not re-expand cells on equal-cost routes around an obstacle', () => {
    const w = createWorld();
    spawnBuilding(w, 'commandCenter', 'player', 8, 8);
    const path = findPath(w, 92, 126, 15, 7, -1, 10);
    expect(path).not.toBeNull();
    // Float32 gScore vs an unrounded double made ties look like improvements
    // and this query blew past the 30k visit cap.
    expect(findPathStats.lastVisited).toBeLessThan(12000);
  });

  it('rejects a goal in another terrain region without searching', () => {
    const w = createWorld();
    wallRow(w, 50);
    expect(findPath(w, 10, 10, 10, 100)).toBeNull();
    expect(findPathStats.lastVisited).toBe(0);
  });

  it('rejects a water goal without searching', () => {
    const w = createWorld();
    wallRow(w, 50);
    expect(findPath(w, 10, 10, 10, 50)).toBeNull();
    expect(findPathStats.lastVisited).toBe(0);
  });
});

describe('isTerrainReachable', () => {
  it('tracks tile changes through rebuildClearance', () => {
    const w = createWorld();
    expect(isTerrainReachable(w, 10, 10, 10, 100, 0)).toBe(true);
    wallRow(w, 50);
    expect(isTerrainReachable(w, 10, 10, 10, 100, 0)).toBe(false);
    expect(isTerrainReachable(w, 10, 10, 200, 40, 0)).toBe(true);
  });

  it('lets a unit standing in a too-tight cell step out to a neighbouring region', () => {
    const w = createWorld();
    wallRow(w, 50);
    // (10,51) hugs the wall: clearance there is below a tank radius, but its
    // neighbour (10,52) is open ground.
    expect(isTerrainReachable(w, 10, 51, 10, 100, 14)).toBe(true);
    expect(isTerrainReachable(w, 10, 51, 10, 10, 14)).toBe(false);
  });
});

describe('requestPathToPoint', () => {
  it('paths to the edge of a footprint when the target is inside it', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 40, 40);
    const m = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    expect(requestPathToPoint(w, m, cc.pos)).toBe(true);
    expect(findPathStats.lastVisited).toBeLessThan(2000);
    expect(m.pathTargetCell).toEqual({ x: 39, y: 39 });
  });
});

describe('medic under a ground order', () => {
  it('keeps its path while walking next to a marine', () => {
    const w = createWorld();
    const med = spawnUnit(w, 'medic', 'player', cellToPx(10, 10));
    // Diagonally behind and inside the follow leash, clear of the route east.
    spawnUnit(w, 'marine', 'player', cellToPx(9, 11));
    med.command = { type: 'move', target: cellToPx(60, 10) };
    const game = { world: w } as Parameters<typeof runTick>[0];
    runTick(game);
    expect(med.path).not.toBeNull();
    const before = med.pos.x;
    for (let i = 0; i < 20; i++) runTick(game);
    // One second at speed 70: the old behaviour moved one tick in ten.
    expect(med.pos.x - before).toBeGreaterThan(50);
  });

  it('still drops its path when idle with no order', () => {
    const w = createWorld();
    const med = spawnUnit(w, 'medic', 'player', cellToPx(10, 10));
    med.path = [cellToPx(12, 10)];
    runHealingSystem(w, 1 / 20);
    expect(med.path).toBeNull();
  });
});

describe('hasOtherTeamNear', () => {
  it('sees only non-neutral entities of another team, and forgets removed ones', () => {
    const w = createWorld();
    const mine = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    spawnUnit(w, 'marine', 'player', cellToPx(12, 10));
    expect(hasOtherTeamNear(w.spatialGrid, 'player', mine.pos.x, mine.pos.y, 200)).toBe(false);
    expect(hasOtherTeamNear(w.spatialGrid, 'enemy', mine.pos.x, mine.pos.y, 200)).toBe(true);
    const foe = spawnUnit(w, 'marine', 'enemy', cellToPx(18, 10));
    expect(hasOtherTeamNear(w.spatialGrid, 'player', mine.pos.x, mine.pos.y, 200)).toBe(true);
    expect(hasOtherTeamNear(w.spatialGrid, 'player', mine.pos.x, mine.pos.y + 2000, 100)).toBe(false);
    foe.hp = 0;
    w.deathQueue.push(foe.id);
    foe.dead = true;
    runTick({ world: w } as Parameters<typeof runTick>[0]);
    expect(hasOtherTeamNear(w.spatialGrid, 'player', mine.pos.x, mine.pos.y, 200)).toBe(false);
  });
});
