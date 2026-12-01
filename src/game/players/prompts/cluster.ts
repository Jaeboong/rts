import type { ViewEntity } from '../types';

/**
 * Per-kind military aggregate produced for the Commander prompt. Replaces
 * per-unit listings (which would dump 500+ lines once armies grow) with one
 * line per kind: centroid (average cell position) and front (the unit nearest
 * to the opposing centroid). Front lets the Commander pick a target cell that
 * actually corresponds to where an engagement is about to happen, instead of
 * picking pixel coords blindly.
 */
export interface MilitaryCluster {
  readonly kind: string;
  readonly count: number;
  readonly centroid: { readonly cellX: number; readonly cellY: number };
  /** Front-most unit toward the opposing centroid, in cell coords. Omitted
   *  when no opposing centroid was provided (no enemy military visible). */
  readonly front?: { readonly cellX: number; readonly cellY: number };
}

const MILITARY_KINDS: ReadonlySet<string> = new Set([
  'marine',
  'tank',
  'tank-light',
  'medic',
]);

/**
 * Compute the centroid (average cellX/cellY) of `entities`. Returns null when
 * the input is empty so callers can branch instead of dividing by zero.
 * Rounding: Math.round on average — display-friendly, deterministic.
 */
export function militaryCentroid(
  entities: readonly ViewEntity[],
  cellPx: number,
): { readonly cellX: number; readonly cellY: number } | null {
  if (entities.length === 0) return null;
  let sx = 0;
  let sy = 0;
  for (const e of entities) {
    sx += e.cellX ?? Math.floor(e.pos.x / cellPx);
    sy += e.cellY ?? Math.floor(e.pos.y / cellPx);
  }
  return {
    cellX: Math.round(sx / entities.length),
    cellY: Math.round(sy / entities.length),
  };
}

/**
 * Filter `entities` to military kinds (marine, tank, tank-light, medic).
 * enemyDummy is intentionally excluded — see aggregateMilitary docstring.
 */
export function selectMilitary(
  entities: readonly ViewEntity[],
): readonly ViewEntity[] {
  return entities.filter((e) => MILITARY_KINDS.has(e.kind));
}

/**
 * Aggregate `entities` into per-kind clusters. Skips kinds with zero units.
 * If `opposingCentroid` is provided, each cluster gets a `front` field — the
 * unit of that kind closest to the opposing centroid (cell-Manhattan tie:
 * lowest id wins for determinism). Without `opposingCentroid`, `front` is
 * omitted. enemyDummy is NOT a military kind here; the caller handles it
 * separately as a count-only line.
 */
export function aggregateMilitary(
  entities: readonly ViewEntity[],
  cellPx: number,
  opposingCentroid?: { readonly cellX: number; readonly cellY: number },
): readonly MilitaryCluster[] {
  const byKind = new Map<string, ViewEntity[]>();
  for (const e of entities) {
    if (!MILITARY_KINDS.has(e.kind)) continue;
    const arr = byKind.get(e.kind);
    if (arr === undefined) byKind.set(e.kind, [e]);
    else arr.push(e);
  }
  const clusters: MilitaryCluster[] = [];
  // Stable kind order — alphabetical on kind name. Avoids non-determinism
  // from Map iteration order, which depends on insertion sequence and may
  // shift when upstream entity ordering changes.
  const kinds = [...byKind.keys()].sort();
  for (const kind of kinds) {
    const units = byKind.get(kind);
    if (units === undefined || units.length === 0) continue;
    const centroid = militaryCentroid(units, cellPx);
    if (centroid === null) continue;
    if (opposingCentroid === undefined) {
      clusters.push({ kind, count: units.length, centroid });
      continue;
    }
    const front = pickFront(units, opposingCentroid, cellPx);
    clusters.push({ kind, count: units.length, centroid, front });
  }
  return clusters;
}

function pickFront(
  units: readonly ViewEntity[],
  opposing: { readonly cellX: number; readonly cellY: number },
  cellPx: number,
): { readonly cellX: number; readonly cellY: number } {
  let bestId = units[0].id;
  let bestCx = units[0].cellX ?? Math.floor(units[0].pos.x / cellPx);
  let bestCy = units[0].cellY ?? Math.floor(units[0].pos.y / cellPx);
  let bestDist = sqDist(bestCx, bestCy, opposing.cellX, opposing.cellY);
  for (let i = 1; i < units.length; i++) {
    const u = units[i];
    const cx = u.cellX ?? Math.floor(u.pos.x / cellPx);
    const cy = u.cellY ?? Math.floor(u.pos.y / cellPx);
    const d = sqDist(cx, cy, opposing.cellX, opposing.cellY);
    if (d < bestDist || (d === bestDist && u.id < bestId)) {
      bestId = u.id;
      bestCx = cx;
      bestCy = cy;
      bestDist = d;
    }
  }
  return { cellX: bestCx, cellY: bestCy };
}

function sqDist(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}
