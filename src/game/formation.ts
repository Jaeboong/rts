import { CELL, type Entity, type EntityId, type Vec2 } from '../types';
import { clampMoveTargetToWalkable } from './commands';
import type { World } from './world';

// Stride between adjacent formation slots (px). 2 * CELL = 32px provides ~4px
// breathing room over the largest pair of units (tank radius 14 → sum 28).
const STRIDE = CELL * 2;

/**
 * Spreads N selected units across spiral-ring slots centered on the click.
 *
 * Returns a map from EntityId → per-unit destination Vec2. The center slot
 * (slot 0) is the click itself. Ring r ≥ 1 contributes 6*r evenly-spaced
 * points at radius r * STRIDE. All candidate slots are passed through
 * clampMoveTargetToWalkable so a slot landing on a blocked cell is snapped
 * to the nearest walkable cell. Greedy-nearest assignment then preserves
 * group shape: the unit closest to the click receives the most central slot.
 *
 * Pure: does not mutate the world or units. Intended to be called once per
 * group right-click before issuing per-unit commands.
 */
export function assignFormationSlots(
  world: World,
  units: readonly Entity[],
  click: Vec2,
): Map<EntityId, Vec2> {
  const out = new Map<EntityId, Vec2>();
  if (units.length === 0) return out;
  if (units.length === 1) {
    out.set(units[0].id, click);
    return out;
  }

  const slots = generateSpiralSlots(click, units.length).map((s) =>
    clampMoveTargetToWalkable(world, s),
  );

  const sortedUnits = [...units].sort((a, b) => {
    const da = distSq(a.pos, click);
    const db = distSq(b.pos, click);
    return da - db;
  });

  const used = new Array<boolean>(slots.length).fill(false);
  for (const unit of sortedUnits) {
    let bestIdx = -1;
    let bestD = Infinity;
    for (let i = 0; i < slots.length; i++) {
      if (used[i]) continue;
      const d = distSq(unit.pos, slots[i]);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;
    used[bestIdx] = true;
    out.set(unit.id, slots[bestIdx]);
  }
  return out;
}

function generateSpiralSlots(center: Vec2, count: number): Vec2[] {
  const slots: Vec2[] = [{ x: center.x, y: center.y }];
  let ring = 1;
  while (slots.length < count) {
    const points = 6 * ring;
    const radius = ring * STRIDE;
    for (let i = 0; i < points; i++) {
      const angle = (i / points) * Math.PI * 2;
      slots.push({
        x: center.x + Math.cos(angle) * radius,
        y: center.y + Math.sin(angle) * radius,
      });
    }
    ring++;
  }
  return slots;
}

function distSq(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}
