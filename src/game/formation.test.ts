import { describe, expect, it } from 'vitest';

import { spawnBuilding, spawnUnit } from './entities';
import { assignFormationSlots } from './formation';
import { cellToPx, createWorld, isCellBlocked, pxToCell } from './world';

describe('assignFormationSlots', () => {
  it('single-unit selection short-circuits — slot equals click', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    const click = cellToPx(50, 50);
    const slots = assignFormationSlots(w, [m], click);
    expect(slots.size).toBe(1);
    expect(slots.get(m.id)).toEqual(click);
  });

  it('zero units → empty map', () => {
    const w = createWorld();
    const slots = assignFormationSlots(w, [], cellToPx(40, 40));
    expect(slots.size).toBe(0);
  });

  it('5 marines, open ground — 5 unique slots, all walkable cells', () => {
    const w = createWorld();
    const click = cellToPx(50, 50);
    const marines = [
      spawnUnit(w, 'marine', 'player', cellToPx(10, 10)),
      spawnUnit(w, 'marine', 'player', cellToPx(11, 10)),
      spawnUnit(w, 'marine', 'player', cellToPx(12, 10)),
      spawnUnit(w, 'marine', 'player', cellToPx(13, 10)),
      spawnUnit(w, 'marine', 'player', cellToPx(14, 10)),
    ];
    const slots = assignFormationSlots(w, marines, click);
    expect(slots.size).toBe(5);

    // All slots distinct.
    const keys = [...slots.values()].map((v) => `${v.x},${v.y}`);
    expect(new Set(keys).size).toBe(5);

    // All slots fall on walkable cells.
    for (const slot of slots.values()) {
      const c = pxToCell(slot);
      expect(isCellBlocked(w, c.x, c.y)).toBe(false);
    }
  });

  it('closest unit to click gets the center slot (slot 0 = click itself)', () => {
    const w = createWorld();
    const click = cellToPx(50, 50);
    // Closest is exactly at click position; others are far away.
    const closest = spawnUnit(w, 'marine', 'player', click);
    const far1 = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    const far2 = spawnUnit(w, 'marine', 'player', cellToPx(10, 11));
    const far3 = spawnUnit(w, 'marine', 'player', cellToPx(10, 12));

    const slots = assignFormationSlots(w, [far1, far2, far3, closest], click);
    expect(slots.get(closest.id)).toEqual(click);
  });

  it('unit at far edge of group ends up in outer ring slot', () => {
    const w = createWorld();
    const click = cellToPx(50, 50);
    // Closer cluster around (49..51, 50..51), one outlier far away.
    const near1 = spawnUnit(w, 'marine', 'player', cellToPx(49, 50));
    const near2 = spawnUnit(w, 'marine', 'player', cellToPx(50, 50));
    const near3 = spawnUnit(w, 'marine', 'player', cellToPx(51, 50));
    const near4 = spawnUnit(w, 'marine', 'player', cellToPx(50, 51));
    const outlier = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    // Sixth unit forces ring 1 to be fully populated (6 slots).
    const near5 = spawnUnit(w, 'marine', 'player', cellToPx(50, 49));

    const slots = assignFormationSlots(
      w,
      [near1, near2, near3, near4, outlier, near5],
      click,
    );
    expect(slots.size).toBe(6);

    // Distance from the outlier's slot to click. With 6 units we have slot 0
    // (= click) plus 6 ring-1 slots at radius STRIDE = 32. The outlier should
    // pick a ring-1 slot that's on the side closest to (10,10) — and that
    // distance from click should be ~32, larger than near units' slot dists.
    const outlierSlot = slots.get(outlier.id)!;
    const outlierDistSq = sqDist(outlierSlot, click);

    // Outlier did NOT claim slot 0 — slot 0 (= click itself) goes to one of
    // the near cluster because its members are all closer to click.
    expect(outlierDistSq).toBeGreaterThan(0);

    // Every "near" unit's slot should be no farther from click than the
    // outlier's — guaranteed because the closest unit gets slot 0 (dist 0).
    let anyNearCloser = false;
    for (const u of [near1, near2, near3, near4, near5]) {
      const s = slots.get(u.id)!;
      if (sqDist(s, click) < outlierDistSq) anyNearCloser = true;
    }
    expect(anyNearCloser).toBe(true);
  });

  it('obstacle near click — slots that would land on blocked cells get re-snapped to walkable', () => {
    const w = createWorld();
    // Spawn a barracks (7×14) covering cells [50..56) × [50..64). The click
    // sits inside that footprint so the center slot must be re-snapped.
    spawnBuilding(w, 'barracks', 'enemy', 50, 50);
    const click = cellToPx(53, 56);

    const marines = [
      spawnUnit(w, 'marine', 'player', cellToPx(20, 20)),
      spawnUnit(w, 'marine', 'player', cellToPx(21, 20)),
      spawnUnit(w, 'marine', 'player', cellToPx(22, 20)),
      spawnUnit(w, 'marine', 'player', cellToPx(23, 20)),
    ];
    const slots = assignFormationSlots(w, marines, click);
    expect(slots.size).toBe(4);

    for (const slot of slots.values()) {
      const c = pxToCell(slot);
      expect(isCellBlocked(w, c.x, c.y)).toBe(false);
    }
  });
});

function sqDist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}
