import { describe, expect, it } from 'vitest';

import { CELL } from '../../types';
import { spawnBuilding, spawnUnit } from '../entities';
import { addEntity, cellToPx, createWorld, removeEntity, type World } from '../world';
import {
  addEntityToGrid,
  BUCKET_PX,
  queryRadius,
  rebuildSpatialGrid,
  removeEntityFromGrid,
  updateEntityInGrid,
} from './spatial-grid';

function bucketsHoldingId(world: World, id: number): number {
  let count = 0;
  for (const arr of world.spatialGrid.buckets.values()) {
    if (arr.includes(id)) count++;
  }
  return count;
}

describe('spatial-grid incremental update', () => {
  it('addEntity hooks the new id into all overlapping buckets', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(5, 5));
    expect(bucketsHoldingId(w, m.id)).toBeGreaterThan(0);
    expect(w.spatialGrid.entityBuckets.has(m.id)).toBe(true);
  });

  it('addEntity flips empty=false on first insert', () => {
    const w = createWorld();
    expect(w.spatialGrid.empty).toBe(true);
    spawnUnit(w, 'marine', 'player', cellToPx(5, 5));
    expect(w.spatialGrid.empty).toBe(false);
  });

  it('removeEntity pulls the id from every bucket and from entityBuckets', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(5, 5));
    const id = m.id;
    removeEntity(w, id);
    expect(bucketsHoldingId(w, id)).toBe(0);
    expect(w.spatialGrid.entityBuckets.has(id)).toBe(false);
  });

  it('updateEntityInGrid is a no-op when AABB stays in the same buckets', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    const before = w.spatialGrid.entityBuckets.get(m.id);
    expect(before).toBeDefined();
    const beforeKeys = before ? [...before] : [];

    // Move 1px — well within the 64px bucket. No bucket change expected.
    m.pos.x += 1;
    m.pos.y += 1;
    updateEntityInGrid(w, m);

    const after = w.spatialGrid.entityBuckets.get(m.id);
    expect(after).toBeDefined();
    const afterKeys = after ? [...after] : [];
    expect(afterKeys).toEqual(beforeKeys);
  });

  it('updateEntityInGrid swaps buckets when AABB crosses a boundary', () => {
    const w = createWorld();
    // Put marine inside bucket (1, 1) by placing it at (BUCKET_PX + something).
    const startX = BUCKET_PX + 8;
    const startY = BUCKET_PX + 8;
    const m = spawnUnit(w, 'marine', 'player', { x: startX, y: startY });
    const beforeKeys = [...(w.spatialGrid.entityBuckets.get(m.id) ?? [])];

    // Hop into bucket (3, 3).
    m.pos.x = 3 * BUCKET_PX + 8;
    m.pos.y = 3 * BUCKET_PX + 8;
    updateEntityInGrid(w, m);

    const afterKeys = [...(w.spatialGrid.entityBuckets.get(m.id) ?? [])];
    expect(afterKeys).not.toEqual(beforeKeys);
    // Old buckets must not contain the id any more.
    for (const k of beforeKeys) {
      const arr = w.spatialGrid.buckets.get(k);
      if (arr) expect(arr).not.toContain(m.id);
    }
    // New buckets must contain the id.
    for (const k of afterKeys) {
      const arr = w.spatialGrid.buckets.get(k);
      expect(arr).toBeDefined();
      expect(arr).toContain(m.id);
    }
  });

  it('queryRadius matches rebuildSpatialGrid result after a series of moves', () => {
    const w = createWorld();
    spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    spawnUnit(w, 'marine', 'player', { x: 200, y: 200 });
    spawnUnit(w, 'marine', 'enemy', { x: 320, y: 320 });
    spawnBuilding(w, 'commandCenter', 'player', 1, 1);
    spawnBuilding(w, 'barracks', 'enemy', 20, 20);

    // Mutate positions and call updateEntityInGrid to mimic movementSystem.
    let i = 0;
    for (const e of w.entities.values()) {
      if (e.cellX !== undefined) continue; // skip buildings
      e.pos.x += (i + 1) * 17;
      e.pos.y += (i + 1) * 11;
      updateEntityInGrid(w, e);
      i++;
    }

    const incrementalOut: number[] = [];
    queryRadius(w.spatialGrid, 200, 200, 6 * CELL, incrementalOut);
    incrementalOut.sort((a, b) => a - b);
    const incrementalSorted = [...incrementalOut];

    // Now do an authoritative rebuild and compare.
    rebuildSpatialGrid(w);
    const rebuiltOut: number[] = [];
    queryRadius(w.spatialGrid, 200, 200, 6 * CELL, rebuiltOut);
    rebuiltOut.sort((a, b) => a - b);

    expect(incrementalSorted).toEqual(rebuiltOut);
  });

  it('addEntityToGrid is idempotent if called twice on the same id', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    // spawnUnit already inserted via addEntity → addEntityToGrid; calling again
    // must not duplicate the entry.
    addEntityToGrid(w, m);
    expect(bucketsHoldingId(w, m.id)).toBe(
      (w.spatialGrid.entityBuckets.get(m.id) ?? []).length,
    );
  });

  it('removeEntityFromGrid on a never-added id is a no-op', () => {
    const w = createWorld();
    expect(() => removeEntityFromGrid(w, 9999)).not.toThrow();
  });

  it('rebuildSpatialGrid restores entityBuckets reverse index', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    rebuildSpatialGrid(w);
    expect(w.spatialGrid.entityBuckets.has(m.id)).toBe(true);
    const keys = w.spatialGrid.entityBuckets.get(m.id);
    expect(keys).toBeDefined();
    expect(keys && keys.length).toBeGreaterThan(0);
  });

  it('addEntity routes through addEntityToGrid for buildings (large AABB)', () => {
    const w = createWorld();
    // CommandCenter is 5×5 cells = 160px wide → spans multiple 64px buckets.
    const cc = spawnBuilding(w, 'commandCenter', 'player', 5, 5);
    const keys = w.spatialGrid.entityBuckets.get(cc.id);
    expect(keys).toBeDefined();
    expect(keys && keys.length).toBeGreaterThan(1);
  });

  it('addEntity called via the world helper inserts into the grid', () => {
    const w = createWorld();
    const e = addEntity(w, {
      kind: 'enemyDummy',
      team: 'enemy',
      pos: { x: 50, y: 50 },
      hp: 1,
      hpMax: 1,
      command: null,
      path: null,
      attackTargetId: null,
    });
    expect(w.spatialGrid.entityBuckets.has(e.id)).toBe(true);
  });
});
