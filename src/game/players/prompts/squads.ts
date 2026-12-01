import type { ViewEntity } from '../types';

import {
  centerCell,
  chebyshev,
  countByKind,
  pxToCell,
  type Cell,
} from './geometry';

const BUCKET_CELLS = 8;
const MAX_SQUADS = 8;
const ENGAGE_CELLS = 14;
const DESTINATION_SPREAD_CELLS = 8;

export interface Squad {
  readonly label: string;
  readonly unitIds: readonly number[];
  readonly kindById: ReadonlyMap<number, string>;
  readonly counts: ReadonlyMap<string, number>;
  readonly center: Cell;
  readonly hpPct: number;
  readonly idle: number;
  readonly destination: Cell | null;
  readonly hostilesNear: number;
}

interface Cluster {
  units: ViewEntity[];
}

// Spatial squads: units whose 8-cell buckets touch form one cluster. Bounded
// to MAX_SQUADS by folding the smallest cluster into its nearest neighbour.
// With a tracker, a squad keeps its label across calls as long as most of its
// members stay together; without one, labels follow size order.
export function buildSquads(
  units: readonly ViewEntity[],
  hostiles: readonly ViewEntity[],
  cellPx: number,
  labels: string,
  tracker?: SquadTracker,
): readonly Squad[] {
  const clusters = clusterUnits(units, cellPx);
  while (clusters.length > MAX_SQUADS) foldSmallest(clusters, cellPx);
  clusters.sort((a, b) => b.units.length - a.units.length || minId(a) - minId(b));
  const names = tracker
    ? tracker.assign(clusters.map((c) => c.units.map((u) => u.id)))
    : clusters.map((_, i) => labelAt(labels, i));
  return clusters
    .map((c, i) => toSquad(c, hostiles, cellPx, names[i]))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function labelAt(labels: string, i: number): string {
  return i < labels.length ? labels[i] : `${labels[labels.length - 1]}${i}`;
}

// Remembers which label each unit last carried so labels survive regrouping.
export class SquadTracker {
  private readonly labels: string;
  private labelOf = new Map<number, string>();

  constructor(labels: string) {
    this.labels = labels;
  }

  // `clusters` must be ordered largest first: bigger groups get first claim on
  // a contested label. Returns one label per cluster, in the same order.
  assign(clusters: readonly (readonly number[])[]): string[] {
    const used = new Set<string>();
    const out: (string | null)[] = clusters.map((ids) => {
      const votes = new Map<string, number>();
      for (const id of ids) {
        const prev = this.labelOf.get(id);
        if (prev !== undefined && !used.has(prev)) votes.set(prev, (votes.get(prev) ?? 0) + 1);
      }
      let best: string | null = null;
      let bestVotes = 0;
      for (const [label, n] of votes) {
        if (n > bestVotes || (n === bestVotes && best !== null && label < best)) {
          best = label;
          bestVotes = n;
        }
      }
      if (best !== null) used.add(best);
      return best;
    });
    let next = 0;
    const final = out.map((label) => {
      if (label !== null) return label;
      while (used.has(labelAt(this.labels, next))) next++;
      const fresh = labelAt(this.labels, next);
      used.add(fresh);
      return fresh;
    });
    this.labelOf = new Map();
    clusters.forEach((ids, i) => {
      for (const id of ids) this.labelOf.set(id, final[i]);
    });
    return final;
  }
}

function minId(c: Cluster): number {
  let m = Infinity;
  for (const u of c.units) m = Math.min(m, u.id);
  return m;
}

function clusterUnits(units: readonly ViewEntity[], cellPx: number): Cluster[] {
  const buckets = new Map<string, ViewEntity[]>();
  for (const u of units) {
    const c = centerCell(u, cellPx);
    const key = `${Math.floor(c.cellX / BUCKET_CELLS)},${Math.floor(c.cellY / BUCKET_CELLS)}`;
    const list = buckets.get(key);
    if (list) list.push(u);
    else buckets.set(key, [u]);
  }
  const seen = new Set<string>();
  const out: Cluster[] = [];
  const keys = [...buckets.keys()].sort();
  for (const start of keys) {
    if (seen.has(start)) continue;
    const cluster: Cluster = { units: [] };
    const stack = [start];
    seen.add(start);
    while (stack.length > 0) {
      const key = stack.pop();
      if (key === undefined) break;
      const members = buckets.get(key);
      if (members) cluster.units.push(...members);
      const [bx, by] = key.split(',').map(Number);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const next = `${bx + dx},${by + dy}`;
          if (seen.has(next) || !buckets.has(next)) continue;
          seen.add(next);
          stack.push(next);
        }
      }
    }
    out.push(cluster);
  }
  return out;
}

function centroid(units: readonly ViewEntity[], cellPx: number): Cell {
  let sx = 0;
  let sy = 0;
  for (const u of units) {
    sx += u.pos.x;
    sy += u.pos.y;
  }
  const n = Math.max(1, units.length);
  return pxToCell({ x: sx / n, y: sy / n }, cellPx);
}

function foldSmallest(clusters: Cluster[], cellPx: number): void {
  let smallest = 0;
  for (let i = 1; i < clusters.length; i++) {
    if (clusters[i].units.length < clusters[smallest].units.length) smallest = i;
  }
  const [gone] = clusters.splice(smallest, 1);
  const from = centroid(gone.units, cellPx);
  let nearest = 0;
  let best = Infinity;
  for (let i = 0; i < clusters.length; i++) {
    const d = chebyshev(from, centroid(clusters[i].units, cellPx));
    if (d < best) {
      best = d;
      nearest = i;
    }
  }
  clusters[nearest].units.push(...gone.units);
}

function dominantDestination(units: readonly ViewEntity[], cellPx: number): Cell | null {
  // Per-unit jitter spreads one order over a few cells, so one order is the
  // mean target with most of the squad close to it; split orders yield null.
  const targets: Cell[] = [];
  for (const u of units) {
    if (u.commandTarget) targets.push(pxToCell(u.commandTarget, cellPx));
  }
  if (targets.length === 0) return null;
  const mean = {
    cellX: Math.round(targets.reduce((s, t) => s + t.cellX, 0) / targets.length),
    cellY: Math.round(targets.reduce((s, t) => s + t.cellY, 0) / targets.length),
  };
  const close = targets.filter((t) => chebyshev(t, mean) <= DESTINATION_SPREAD_CELLS).length;
  return close * 2 >= units.length ? mean : null;
}

function toSquad(
  c: Cluster,
  hostiles: readonly ViewEntity[],
  cellPx: number,
  label: string,
): Squad {
  const units = [...c.units].sort((a, b) => a.id - b.id);
  const center = centroid(units, cellPx);
  let hp = 0;
  let hpMax = 0;
  let idle = 0;
  for (const u of units) {
    hp += u.hp;
    hpMax += u.maxHp;
    if (u.commandType === undefined) idle++;
  }
  let near = 0;
  for (const h of hostiles) {
    if (chebyshev(center, centerCell(h, cellPx)) <= ENGAGE_CELLS) near++;
  }
  return {
    label,
    unitIds: units.map((u) => u.id),
    kindById: new Map(units.map((u) => [u.id, u.kind])),
    counts: countByKind(units),
    center,
    hpPct: hpMax > 0 ? Math.round((hp / hpMax) * 100) : 0,
    idle,
    destination: dominantDestination(units, cellPx),
    hostilesNear: near,
  };
}
