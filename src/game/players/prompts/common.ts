import type { ArmyTarget, Directive } from '../agents/types';
import type { GameView, ViewEntity } from '../types';

import { centerCell, chebyshev, fmtCell, formatClock, pxToCell, type Cell } from './geometry';

export const WORKERS_PER_DEPOT = 6;

export function formatHeader(view: GameView): string {
  const income = view.income ?? { minerals: 0, gas: 0 };
  const sign = (n: number): string => `${n >= 0 ? '+' : ''}${Math.round(n)}`;
  return `Time ${formatClock(view.tick)} | bank ${view.resources.minerals}M ${view.resources.gas}G | net income/min ${sign(income.minerals)}M ${sign(income.gas)}G`;
}

export interface ResolvedTarget {
  readonly text: string;
  readonly cell: Cell | null;
  readonly entity: ViewEntity | null;
}

// Turns the directive's army target into something an agent can act on
// without lookups: the cell to walk to and whether the target still exists.
export function resolveArmyTarget(t: ArmyTarget, view: GameView): ResolvedTarget {
  const cellPx = view.mapInfo.cellPx;
  switch (t.type) {
    case 'idle':
      return { text: 'IDLE (hold, react to threats only)', cell: null, entity: null };
    case 'defend':
      return { text: 'DEFEND (stay near own bases and turrets)', cell: null, entity: null };
    case 'attackMove': {
      const cell = pxToCell(t.pos, cellPx);
      return { text: `ATTACK-MOVE to ${fmtCell(cell)}`, cell, entity: null };
    }
    case 'attack': {
      const e = view.visibleEnemies.find((x) => x.id === t.targetId) ?? null;
      if (e === null) {
        return { text: `ATTACK #${t.targetId}: target destroyed, hold until new orders`, cell: null, entity: null };
      }
      const cell = centerCell(e, cellPx);
      return {
        text: `ATTACK ${e.kind} #${e.id} at ${fmtCell(cell)}, hp ${e.hp}/${e.maxHp}`,
        cell,
        entity: e,
      };
    }
  }
}

export function shortArmyTarget(t: ArmyTarget, cellPx: number): string {
  switch (t.type) {
    case 'idle':
      return 'idle';
    case 'defend':
      return 'defend';
    case 'attack':
      return `attack #${t.targetId}`;
    case 'attackMove':
      return `attackMove ${fmtCell(pxToCell(t.pos, cellPx))}`;
  }
}

export function directiveCore(d: Directive, cellPx: number): string {
  const parts = [
    shortArmyTarget(d.armyTarget, cellPx),
    `focus ${d.productionFocus}`,
    `expansion ${d.expansionPriority}`,
    `posture ${d.defensePosture}`,
  ];
  if (d.buildHub) parts.push(`hub (${d.buildHub.cellX},${d.buildHub.cellY})`);
  if (d.stagingPos) parts.push(`staging ${fmtCell(pxToCell(d.stagingPos, cellPx))}`);
  if (d.armyGoal) {
    parts.push(
      `goal ${Object.entries(d.armyGoal)
        .map(([k, n]) => `${n} ${k}`)
        .join(', ')}`,
    );
  }
  if (d.harassTarget) {
    parts.push(
      d.harassTarget.type === 'id'
        ? `harass #${d.harassTarget.targetId}`
        : `harass ${fmtCell(pxToCell(d.harassTarget.pos, cellPx))}`,
    );
  }
  return parts.join(' | ');
}

export function sameDirective(a: Directive, b: Directive, cellPx: number): boolean {
  return directiveCore(a, cellPx) === directiveCore(b, cellPx);
}

export function unitsWithin(
  units: readonly ViewEntity[],
  cell: Cell,
  radius: number,
  cellPx: number,
): number {
  let n = 0;
  for (const u of units) {
    if (chebyshev(centerCell(u, cellPx), cell) <= radius) n++;
  }
  return n;
}

export function appendFeedback(lines: string[], feedback: readonly string[] | undefined): void {
  if (!feedback || feedback.length === 0) return;
  lines.push('Rejected last call (fix or drop these):');
  for (const f of feedback.slice(0, 8)) lines.push(`  - ${f}`);
  if (feedback.length > 8) lines.push(`  - (+${feedback.length - 8} more)`);
}
