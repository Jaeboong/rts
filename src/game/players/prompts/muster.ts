import type { ArmyGoal, Directive } from '../agents/types';
import type { GameView, ViewEntity } from '../types';

import { resolveArmyTarget, unitsWithin } from './common';
import {
  MILITARY_KINDS,
  centerCell,
  chebyshev,
  countByKind,
  fmtCell,
  pxToCell,
  type Cell,
} from './geometry';

export const STAGING_ARRIVED_PCT = 70;
const STAGING_RADIUS_CELLS = 10;

export interface GoalProgress {
  readonly met: boolean;
  readonly text: string;
}

export function goalProgress(goal: ArmyGoal, army: readonly ViewEntity[]): GoalProgress {
  const have = countByKind(army);
  const parts: string[] = [];
  let met = true;
  for (const [kind, want] of Object.entries(goal)) {
    if (want === undefined) continue;
    const n = have.get(kind) ?? 0;
    if (n < want) met = false;
    parts.push(`${kind} ${n}/${want}`);
  }
  return { met, text: parts.join(', ') };
}

export interface Muster {
  /** True when the directive is an attack on a position or building. */
  readonly offensive: boolean;
  /** Every precondition for the push (army goal, staging) holds right now. */
  readonly ready: boolean;
  /** Where the army waits while not ready; null when there is nowhere to hold. */
  readonly holdCell: Cell | null;
  readonly targetCell: Cell | null;
  /** One line per precondition, already worded for the prompt. */
  readonly lines: readonly string[];
}

// Works out whether an ordered attack may go in yet. The commander can ask
// for the army to reach a size (armyGoal) and to gather first (stagingPos);
// the engine, not the model, holds the push until both are satisfied.
export function musterState(view: GameView, d: Directive): Muster {
  const cellPx = view.mapInfo.cellPx;
  const army = view.myEntities.filter((e) => MILITARY_KINDS.has(e.kind));
  const offensive = d.armyTarget.type === 'attack' || d.armyTarget.type === 'attackMove';
  const targetCell = resolveArmyTarget(d.armyTarget, view).cell;
  const lines: string[] = [];
  let ready = true;

  if (d.armyGoal) {
    const g = goalProgress(d.armyGoal, army);
    if (!g.met) ready = false;
    lines.push(`army goal: ${g.text} -> ${g.met ? 'met' : 'NOT met'}`);
  }

  const stagingCell = d.stagingPos ? pxToCell(d.stagingPos, cellPx) : null;
  if (stagingCell) {
    const there = unitsWithin(army, stagingCell, STAGING_RADIUS_CELLS, cellPx);
    const pct = army.length > 0 ? Math.round((there / army.length) * 100) : 0;
    const arrived = pct >= STAGING_ARRIVED_PCT;
    if (!arrived) ready = false;
    lines.push(
      `staging ${fmtCell(stagingCell)}: ${there}/${army.length} gathered (${pct}%) -> ${arrived ? 'gathered' : 'NOT gathered'}`,
    );
  }

  return {
    offensive,
    ready,
    holdCell: stagingCell ?? homeCell(view, army, cellPx),
    targetCell,
    lines,
  };
}

function homeCell(view: GameView, army: readonly ViewEntity[], cellPx: number): Cell | null {
  const ccs = view.myEntities.filter((e) => e.kind === 'commandCenter');
  if (ccs.length === 0) return null;
  if (army.length === 0) return centerCell(ccs[0], cellPx);
  const sx = army.reduce((s, u) => s + u.pos.x, 0) / army.length;
  const sy = army.reduce((s, u) => s + u.pos.y, 0) / army.length;
  const centroid = pxToCell({ x: sx, y: sy }, cellPx);
  let best = ccs[0];
  for (const cc of ccs) {
    if (chebyshev(centerCell(cc, cellPx), centroid) < chebyshev(centerCell(best, cellPx), centroid)) {
      best = cc;
    }
  }
  return centerCell(best, cellPx);
}
