import type { ViewEntity } from '../types';

import {
  BUILDING_KINDS,
  MILITARY_KINDS,
  centerCell,
  chebyshev,
  type Cell,
} from './geometry';

const BASE_RADIUS_CELLS = 45;
export const BASE_THREAT_CELLS = 18;

export interface Base {
  readonly label: string;
  readonly cc: ViewEntity;
  readonly center: Cell;
  readonly buildings: readonly ViewEntity[];
}

export interface BaseGrouping {
  readonly bases: readonly Base[];
  readonly loose: readonly ViewEntity[];
}

// Each commandCenter anchors a base; every other building joins the nearest
// CC within BASE_RADIUS_CELLS. Labels follow CC id order so they stay stable
// while the CC lives.
export function groupBases(
  entities: readonly ViewEntity[],
  cellPx: number,
  prefix: string,
): BaseGrouping {
  const ccs = entities
    .filter((e) => e.kind === 'commandCenter')
    .sort((a, b) => a.id - b.id);
  const members: ViewEntity[][] = ccs.map(() => []);
  const loose: ViewEntity[] = [];
  for (const e of entities) {
    if (!BUILDING_KINDS.has(e.kind) || e.kind === 'commandCenter') continue;
    const c = centerCell(e, cellPx);
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < ccs.length; i++) {
      const d = chebyshev(c, centerCell(ccs[i], cellPx));
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    if (best >= 0 && bestDist <= BASE_RADIUS_CELLS) members[best].push(e);
    else loose.push(e);
  }
  const bases = ccs.map((cc, i) => ({
    label: `${prefix}${i + 1}`,
    cc,
    center: centerCell(cc, cellPx),
    buildings: members[i].sort((a, b) => a.id - b.id),
  }));
  return { bases, loose };
}

export function countKind(base: Base, kind: string): number {
  let n = 0;
  for (const b of base.buildings) if (b.kind === kind) n++;
  return n;
}

export function hostilesNear(
  center: Cell,
  hostiles: readonly ViewEntity[],
  cellPx: number,
  radius: number = BASE_THREAT_CELLS,
): number {
  let n = 0;
  for (const h of hostiles) {
    if (!MILITARY_KINDS.has(h.kind)) continue;
    if (chebyshev(center, centerCell(h, cellPx)) <= radius) n++;
  }
  return n;
}

export function nearestBase(
  bases: readonly Base[],
  c: Cell,
): { readonly base: Base; readonly dist: number } | null {
  let best: { base: Base; dist: number } | null = null;
  for (const b of bases) {
    const d = chebyshev(b.center, c);
    if (best === null || d < best.dist) best = { base: b, dist: d };
  }
  return best;
}
