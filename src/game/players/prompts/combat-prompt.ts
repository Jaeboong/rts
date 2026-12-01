import { BUILDING_DEFS, UNIT_DEFS } from '../../balance';
import type { Directive } from '../agents/types';
import type { GameView, ViewEntity } from '../types';

import { groupBases, hostilesNear } from './bases';
import { appendFeedback, resolveArmyTarget } from './common';
import {
  MILITARY_KINDS,
  centerCell,
  chebyshev,
  fmtCell,
  formatClock,
  formatComposition,
  pxToCell,
} from './geometry';
import { formatLossLine, type LossSummary } from './loss-window';
import { musterState } from './muster';
import { buildSquads, type Squad, type SquadTracker } from './squads';

const ARRIVED_CELLS = 5;

export interface CombatPromptInput {
  readonly recent?: LossSummary;
  readonly feedback?: readonly string[];
  /** Keeps squad labels stable across calls. */
  readonly tracker?: SquadTracker;
  /** The push for the current target was already let through; do not hold it again. */
  readonly pushReleased?: boolean;
  /** Units the engine runs as a harass detachment; hidden from the squad list. */
  readonly harassIds?: ReadonlySet<number>;
}

export interface CombatPrompt {
  readonly text: string;
  readonly squads: readonly Squad[];
}

// Squad-level view: the engine groups units and reports position, health,
// current destination and contact, so prompt and reply size stay flat however
// large the army is. The returned squads are the membership snapshot the
// parser resolves labels against.
export function buildCombatPrompt(
  view: GameView,
  directive: Directive,
  input: CombatPromptInput = {},
): CombatPrompt {
  const cellPx = view.mapInfo.cellPx;
  const allArmy = view.myEntities.filter((e) => MILITARY_KINDS.has(e.kind));
  const harassIds = input.harassIds ?? new Set<number>();
  const myArmy = allArmy.filter((e) => !harassIds.has(e.id));
  const detachment = allArmy.filter((e) => harassIds.has(e.id));
  const enemyArmy = view.visibleEnemies.filter(
    (e) => MILITARY_KINDS.has(e.kind) || e.kind === 'enemyDummy',
  );
  const squads = buildSquads(myArmy, enemyArmy, cellPx, 'ABCDEFGH', input.tracker);
  const enemyGroups = buildSquads(enemyArmy, myArmy, cellPx, 'abcdefgh');
  const mine = groupBases(view.myEntities, cellPx, 'B');
  const theirs = groupBases(view.visibleEnemies, cellPx, 'E');

  const lines: string[] = [`Time ${formatClock(view.tick)} | ${formatRanges(cellPx)}`];
  appendOrders(lines, view, directive, input.pushReleased === true, detachment);
  lines.push('');

  lines.push('My squads:');
  if (squads.length === 0) lines.push('  (no military units)');
  for (const s of squads) lines.push(`  ${formatSquad(s)}`);
  lines.push('Enemy groups:');
  if (enemyGroups.length === 0) lines.push('  (none seen)');
  for (const g of enemyGroups) {
    lines.push(
      `  ${g.label}: ${formatComposition(g.counts)} at ${fmtCell(g.center)}${g.destination ? `, moving to ${fmtCell(g.destination)}` : ''}`,
    );
  }

  const turrets = view.visibleEnemies.filter((e) => e.kind === 'turret');
  if (turrets.length > 0) {
    lines.push(
      `Enemy turrets: ${turrets.map((t) => fmtCell(centerCell(t, cellPx))).join(' ')}`,
    );
  }
  if (theirs.bases.length > 0) {
    lines.push(
      `Enemy bases: ${theirs.bases.map((b) => `${b.label} ${fmtCell(b.center)}`).join(' | ')}`,
    );
  }
  lines.push(
    `My bases: ${
      mine.bases.length > 0
        ? mine.bases
            .map((b) => {
              const n = hostilesNear(b.center, enemyArmy, cellPx);
              return `${b.label} ${fmtCell(b.center)}${n > 0 ? ` UNDER ATTACK by ${n}` : ''}`;
            })
            .join(' | ')
        : 'none'
    }`,
  );
  const loss = formatLossLine(input.recent);
  if (loss) lines.push(loss);
  appendFeedback(lines, input.feedback);
  return { text: lines.join('\n'), squads };
}

function formatRanges(cellPx: number): string {
  const range = (px: number | undefined): number => Math.round((px ?? 0) / cellPx);
  return `attack range in cells: marine ${range(UNIT_DEFS.marine.attackRange)}, tank ${range(UNIT_DEFS.tank.attackRange)}, tank-light ${range(UNIT_DEFS['tank-light'].attackRange)}, enemy turret ${range(BUILDING_DEFS.turret.attackRange)}`;
}

function appendOrders(
  lines: string[],
  view: GameView,
  d: Directive,
  pushReleased: boolean,
  detachment: readonly ViewEntity[],
): void {
  const cellPx = view.mapInfo.cellPx;
  if (d.setAtTick === -1) {
    lines.push('Orders: none yet. Hold near own bases and answer attacks.');
    return;
  }
  lines.push(`Orders: ${resolveArmyTarget(d.armyTarget, view).text} | posture ${d.defensePosture}`);
  const muster = musterState(view, d);
  if (muster.targetCell !== null && muster.lines.length > 0) {
    for (const line of muster.lines) lines.push(`  ${line}`);
    if (pushReleased || muster.ready) {
      lines.push('  -> GO: the push is released, send squads to the target');
    } else {
      lines.push(
        `  -> HOLD: gather at ${muster.holdCell ? fmtCell(muster.holdCell) : 'your base'}; the engine keeps orders away from the target until this clears`,
      );
    }
  }
  if (d.harassTarget) {
    if (detachment.length > 0) {
      const sx = detachment.reduce((n, u) => n + u.pos.x, 0) / detachment.length;
      const sy = detachment.reduce((n, u) => n + u.pos.y, 0) / detachment.length;
      lines.push(
        `  harass: the engine runs a detachment of ${detachment.length} near ${fmtCell(pxToCell({ x: sx, y: sy }, cellPx))}; it is not in your squads`,
      );
    } else {
      lines.push('  harass: the engine will detach a few fast units when it can');
    }
  }
  if (d.notes) lines.push(`  note: ${d.notes}`);
}

function formatSquad(s: Squad): string {
  const total = s.unitIds.length;
  let state: string;
  if (s.destination) {
    const dist = chebyshev(s.center, s.destination);
    state =
      dist <= ARRIVED_CELLS
        ? `at destination ${fmtCell(s.destination)}`
        : `moving to ${fmtCell(s.destination)}, ${dist} cells left`;
  } else if (s.idle === total) {
    state = 'idle';
  } else if (s.idle === 0) {
    state = 'busy, no single destination';
  } else {
    state = `${s.idle} of ${total} idle`;
  }
  const contact = s.hostilesNear > 0 ? `, IN CONTACT with ${s.hostilesNear} enemy` : '';
  return `${s.label}: ${formatComposition(s.counts)} at ${fmtCell(s.center)} hp ${s.hpPct}% | ${state}${contact}`;
}
