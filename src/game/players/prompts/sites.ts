import { BUILDING_DEFS } from '../../balance';
import type { BuildingKind } from '../../../types';
import type { GameView, ViewEntity } from '../types';

import { anchorCell, centerCell, chebyshev, manhattan, type Cell } from './geometry';

// Same reach the engine's gather gate allows (GATHER_MAX_CC_CELLS).
export const OWN_BASE_CELLS = 30;
const GEYSER_REACH_CELLS = 40;
const SITE_STEP = 2;
const SITE_MARGIN = 1;
const EXPANSION_BUCKET = 20;
const EXPANSION_MIN_CC_DIST = 30;

// Legal top-left cells for `kind`, nearest to `near` first. Uses the view's
// live occupancy probe plus a 1-cell walk margin, and keeps picks from
// overlapping one another so the model can take several in one reply.
export function findBuildSites(
  view: GameView,
  kind: BuildingKind,
  near: Cell,
  count: number,
  maxRadius: number = 16,
): readonly Cell[] {
  const probe = view.isFootprintFree;
  if (!probe || count <= 0) return [];
  const def = BUILDING_DEFS[kind];
  const w = def.w + 2 * SITE_MARGIN;
  const h = def.h + 2 * SITE_MARGIN;
  const out: Cell[] = [];
  const originX = near.cellX - Math.floor(def.w / 2);
  const originY = near.cellY - Math.floor(def.h / 2);
  for (let r = 0; r <= maxRadius && out.length < count; r += SITE_STEP) {
    for (let dy = -r; dy <= r && out.length < count; dy += SITE_STEP) {
      for (let dx = -r; dx <= r && out.length < count; dx += SITE_STEP) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = originX + dx;
        const y = originY + dy;
        if (!probe(x - SITE_MARGIN, y - SITE_MARGIN, w, h)) continue;
        if (out.some((s) => Math.abs(s.cellX - x) < w && Math.abs(s.cellY - y) < h)) continue;
        out.push({ cellX: x, cellY: y });
      }
    }
  }
  return out;
}

export interface ResourceSpot {
  readonly node: ViewEntity;
  readonly cell: Cell;
  readonly ccId: number;
}

function claimedCells(my: readonly ViewEntity[], kind: string): Set<string> {
  const out = new Set<string>();
  for (const e of my) {
    if (e.kind !== kind || e.cellX === undefined || e.cellY === undefined) continue;
    out.add(`${e.cellX},${e.cellY}`);
  }
  return out;
}

// Unclaimed nodes of `nodeKind` within OWN_BASE_CELLS of a finished own CC,
// measured as the engine's gather gate does: Manhattan on top-left cells.
export function unclaimedInReach(
  view: GameView,
  nodeKind: 'mineralNode' | 'gasGeyser',
): readonly ResourceSpot[] {
  const cellPx = view.mapInfo.cellPx;
  // Refineries need no worker trips, so a geyser a little further out still pays.
  const reach = nodeKind === 'gasGeyser' ? GEYSER_REACH_CELLS : OWN_BASE_CELLS;
  const claimed = claimedCells(
    view.myEntities,
    nodeKind === 'mineralNode' ? 'supplyDepot' : 'refinery',
  );
  const ccs = view.myEntities.filter(
    (e) => e.kind === 'commandCenter' && !e.underConstruction,
  );
  const out: ResourceSpot[] = [];
  for (const node of view.visibleResources) {
    if (node.kind !== nodeKind) continue;
    const cell = anchorCell(node, cellPx);
    if (claimed.has(`${cell.cellX},${cell.cellY}`)) continue;
    let best: { id: number; d: number } | null = null;
    for (const cc of ccs) {
      const d = manhattan(cell, anchorCell(cc, cellPx));
      if (d <= reach && (best === null || d < best.d)) best = { id: cc.id, d };
    }
    if (best) out.push({ node, cell, ccId: best.id });
  }
  return out.sort((a, b) => a.node.id - b.node.id);
}

export interface ExpansionSite {
  readonly label: string;
  readonly center: Cell;
  readonly nodes: number;
  readonly geysers: number;
  readonly ccCell: Cell | null;
  readonly distToOwnCC: number | null;
  readonly enemiesNear: number;
}

// Clusters of mineral nodes that no CC (mine or theirs) already covers.
export function expansionSites(view: GameView, max: number = 3): readonly ExpansionSite[] {
  const cellPx = view.mapInfo.cellPx;
  const myCCs = view.myEntities.filter((e) => e.kind === 'commandCenter');
  const allCCs = [
    ...myCCs,
    ...view.visibleEnemies.filter((e) => e.kind === 'commandCenter'),
  ];
  const buckets = new Map<string, Cell[]>();
  for (const n of view.visibleResources) {
    if (n.kind !== 'mineralNode') continue;
    const c = centerCell(n, cellPx);
    if (allCCs.some((cc) => chebyshev(c, centerCell(cc, cellPx)) < EXPANSION_MIN_CC_DIST)) {
      continue;
    }
    const key = `${Math.floor(c.cellX / EXPANSION_BUCKET)},${Math.floor(c.cellY / EXPANSION_BUCKET)}`;
    const list = buckets.get(key);
    if (list) list.push(c);
    else buckets.set(key, [c]);
  }
  const sites: Omit<ExpansionSite, 'label'>[] = [];
  for (const cells of buckets.values()) {
    const center = {
      cellX: Math.round(cells.reduce((s, c) => s + c.cellX, 0) / cells.length),
      cellY: Math.round(cells.reduce((s, c) => s + c.cellY, 0) / cells.length),
    };
    let geysers = 0;
    for (const g of view.visibleResources) {
      if (g.kind === 'gasGeyser' && chebyshev(center, centerCell(g, cellPx)) <= 18) geysers++;
    }
    let dist: number | null = null;
    for (const cc of myCCs) {
      const d = chebyshev(center, centerCell(cc, cellPx));
      if (dist === null || d < dist) dist = d;
    }
    let enemies = 0;
    for (const e of view.visibleEnemies) {
      if (e.kind === 'worker') continue;
      if (chebyshev(center, centerCell(e, cellPx)) <= 20) enemies++;
    }
    const [ccCell] = findBuildSites(view, 'commandCenter', center, 1, 18);
    sites.push({
      center,
      nodes: cells.length,
      geysers,
      ccCell: ccCell ?? null,
      distToOwnCC: dist,
      enemiesNear: enemies,
    });
  }
  sites.sort(
    (a, b) =>
      a.enemiesNear - b.enemiesNear ||
      (a.distToOwnCC ?? Infinity) - (b.distToOwnCC ?? Infinity) ||
      a.center.cellX - b.center.cellX ||
      a.center.cellY - b.center.cellY,
  );
  return sites.slice(0, max).map((s, i) => ({ ...s, label: `X${i + 1}` }));
}
