import type { Vec2 } from '../../../types';
import type { ViewEntity } from '../types';

export interface Cell {
  readonly cellX: number;
  readonly cellY: number;
}

const TICKS_PER_SEC = 20;

export const MILITARY_KINDS: ReadonlySet<string> = new Set([
  'marine',
  'tank',
  'tank-light',
  'medic',
]);
export const BUILDING_KINDS: ReadonlySet<string> = new Set([
  'commandCenter',
  'supplyDepot',
  'barracks',
  'factory',
  'refinery',
  'turret',
]);
export const PRODUCER_KINDS: ReadonlySet<string> = new Set([
  'commandCenter',
  'barracks',
  'factory',
]);

export function anchorCell(e: ViewEntity, cellPx: number): Cell {
  return {
    cellX: e.cellX ?? Math.floor(e.pos.x / cellPx),
    cellY: e.cellY ?? Math.floor(e.pos.y / cellPx),
  };
}

export function centerCell(e: ViewEntity, cellPx: number): Cell {
  return pxToCell(e.pos, cellPx);
}

export function pxToCell(p: Vec2, cellPx: number): Cell {
  return { cellX: Math.floor(p.x / cellPx), cellY: Math.floor(p.y / cellPx) };
}

export function cellCenterPx(c: Cell, cellPx: number): Vec2 {
  return { x: c.cellX * cellPx + cellPx / 2, y: c.cellY * cellPx + cellPx / 2 };
}

export function chebyshev(a: Cell, b: Cell): number {
  return Math.max(Math.abs(a.cellX - b.cellX), Math.abs(a.cellY - b.cellY));
}

export function manhattan(a: Cell, b: Cell): number {
  return Math.abs(a.cellX - b.cellX) + Math.abs(a.cellY - b.cellY);
}

export function fmtCell(c: Cell): string {
  return `(${c.cellX},${c.cellY})`;
}

export function formatClock(tick: number): string {
  const total = Math.max(0, Math.floor(tick / TICKS_PER_SEC));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export function formatAgo(nowTick: number, thenTick: number): string {
  return formatClock(Math.max(0, nowTick - thenTick));
}

export function countByKind(entities: readonly ViewEntity[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of entities) out.set(e.kind, (out.get(e.kind) ?? 0) + 1);
  return out;
}

const KIND_ORDER: readonly string[] = [
  'marine',
  'medic',
  'tank-light',
  'tank',
  'worker',
  'enemyDummy',
];

export function formatComposition(counts: ReadonlyMap<string, number>): string {
  const parts: string[] = [];
  for (const k of KIND_ORDER) {
    const n = counts.get(k) ?? 0;
    if (n > 0) parts.push(`${n} ${k}`);
  }
  for (const [k, n] of counts) {
    if (!KIND_ORDER.includes(k) && n > 0) parts.push(`${n} ${k}`);
  }
  return parts.length > 0 ? parts.join(', ') : 'none';
}
