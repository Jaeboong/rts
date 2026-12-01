import { BUILDING_DEFS, UNIT_DEFS } from '../../balance';
import type { Directive } from '../agents/types';
import type { GameView, ViewEntity } from '../types';

import { groupBases, hostilesNear } from './bases';
import { appendFeedback, resolveArmyTarget, unitsWithin } from './common';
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
import { buildSquads, type Squad } from './squads';

export const STAGING_ARRIVED_PCT = 70;
const STAGING_RADIUS_CELLS = 10;
const ARRIVED_CELLS = 5;

export interface CombatPromptInput {
  readonly recent?: LossSummary;
  readonly feedback?: readonly string[];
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
  const myArmy = view.myEntities.filter((e) => MILITARY_KINDS.has(e.kind));
  const enemyArmy = view.visibleEnemies.filter(
    (e) => MILITARY_KINDS.has(e.kind) || e.kind === 'enemyDummy',
  );
  const squads = buildSquads(myArmy, enemyArmy, cellPx, 'ABCDEFGH');
  const enemyGroups = buildSquads(enemyArmy, myArmy, cellPx, 'abcdefgh');
  const mine = groupBases(view.myEntities, cellPx, 'B');
  const theirs = groupBases(view.visibleEnemies, cellPx, 'E');

  const lines: string[] = [`Time ${formatClock(view.tick)} | ${formatRanges(cellPx)}`];
  appendOrders(lines, view, directive, myArmy);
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
  myArmy: readonly ViewEntity[],
): void {
  const cellPx = view.mapInfo.cellPx;
  if (d.setAtTick === -1) {
    lines.push('Orders: none yet. Hold near own bases and answer attacks.');
    return;
  }
  lines.push(`Orders: ${resolveArmyTarget(d.armyTarget, view).text} | posture ${d.defensePosture}`);
  if (d.stagingPos) {
    const cell = pxToCell(d.stagingPos, cellPx);
    const there = unitsWithin(myArmy, cell, STAGING_RADIUS_CELLS, cellPx);
    const pct = myArmy.length > 0 ? Math.round((there / myArmy.length) * 100) : 0;
    const verdict = pct >= STAGING_ARRIVED_PCT ? 'READY: push to the target' : 'HOLD: keep gathering here';
    lines.push(
      `  staging ${fmtCell(cell)}: ${there}/${myArmy.length} gathered (${pct}%) -> ${verdict}`,
    );
  }
  if (d.harassTarget) {
    const h = d.harassTarget;
    if (h.type === 'pos') {
      lines.push(`  harass: send a small fast detachment to ${fmtCell(pxToCell(h.pos, cellPx))}`);
    } else {
      const e = view.visibleEnemies.find((x) => x.id === h.targetId);
      lines.push(
        e
          ? `  harass: send a small fast detachment at ${e.kind} #${e.id} ${fmtCell(centerCell(e, cellPx))}`
          : `  harass: target #${h.targetId} is destroyed, skip`,
      );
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
