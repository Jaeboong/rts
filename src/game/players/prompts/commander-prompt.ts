import type { Directive } from '../agents/types';
import type { GameView, ViewEntity } from '../types';

import { countKind, groupBases, hostilesNear, nearestBase, type Base } from './bases';
import {
  WORKERS_PER_DEPOT,
  appendFeedback,
  directiveCore,
  formatHeader,
  resolveArmyTarget,
  sameDirective,
  unitsWithin,
} from './common';
import { armyValue, factoriesSustained } from './costs';
import {
  MILITARY_KINDS,
  centerCell,
  countByKind,
  fmtCell,
  formatAgo,
  formatComposition,
  pxToCell,
} from './geometry';
import { formatLossLine, type LossSummary } from './loss-window';
import { expansionSites } from './sites';
import { buildSquads } from './squads';

const ARRIVAL_CELLS = 15;
const HISTORY_SHOWN = 3;

export interface CommanderPromptInput {
  readonly history: readonly Directive[];
  readonly recent?: LossSummary;
  readonly feedback?: readonly string[];
}

// Strategic view: computed comparisons (army value, capacity, gas sustain) and
// per-base summaries instead of per-entity lists, so size stays flat as the
// game grows. Coordinates are cells throughout.
export function buildCommanderPrompt(view: GameView, input: CommanderPromptInput): string {
  const cellPx = view.mapInfo.cellPx;
  const myArmy = view.myEntities.filter((e) => MILITARY_KINDS.has(e.kind));
  const enemyArmy = view.visibleEnemies.filter((e) => MILITARY_KINDS.has(e.kind));
  const mine = groupBases(view.myEntities, cellPx, 'B');
  const theirs = groupBases(view.visibleEnemies, cellPx, 'E');

  const lines: string[] = [formatHeader(view)];
  lines.push(formatEconomy(view.myEntities));
  lines.push(formatArmyValue(myArmy, enemyArmy));
  lines.push(`Enemy army: ${formatComposition(countByKind(enemyArmy))}`);
  const loss = formatLossLine(input.recent);
  if (loss) lines.push(loss);
  lines.push('');

  lines.push('My bases:');
  if (mine.bases.length === 0) lines.push('  (no command center)');
  for (const b of mine.bases) lines.push(`  ${formatMyBase(b, enemyArmy, cellPx)}`);
  lines.push('Enemy bases (ids are valid attack targets):');
  if (theirs.bases.length === 0 && theirs.loose.length === 0) lines.push('  (none seen)');
  for (const b of theirs.bases) lines.push(`  ${formatEnemyBase(b)}`);
  if (theirs.loose.length > 0) {
    lines.push(`  outlying: ${theirs.loose.map((e) => idAt(e, cellPx)).join(' ')}`);
  }

  appendGroups(lines, 'My army groups:', myArmy, enemyArmy, cellPx, 'ABCDEFGH', null);
  appendGroups(lines, 'Enemy army groups:', enemyArmy, myArmy, cellPx, 'abcdefgh', mine.bases);

  const sites = expansionSites(view);
  if (sites.length > 0) {
    lines.push(
      `Expansion sites: ${sites
        .map(
          (s) =>
            `${s.label} ${fmtCell(s.center)} ${s.nodes} nodes${s.geysers > 0 ? ` + ${s.geysers} geyser` : ''}, ${s.distToOwnCC ?? '?'} cells from my nearest CC, ${s.enemiesNear} enemy nearby`,
        )
        .join(' | ')}`,
    );
  }
  lines.push('');

  appendDirectives(lines, view, input.history, myArmy);
  appendFeedback(lines, input.feedback);
  return lines.join('\n');
}

function formatEconomy(my: readonly ViewEntity[]): string {
  const n = (kind: string): number => my.filter((e) => e.kind === kind).length;
  const built = (kind: string): number =>
    my.filter((e) => e.kind === kind && !e.underConstruction).length;
  const depots = built('supplyDepot');
  const refineries = built('refinery');
  const factories = n('factory');
  const sustain = factoriesSustained(refineries);
  const gasNote =
    factories > sustain
      ? `gas sustains only ${sustain} of ${factories} factories on tanks`
      : `gas sustains ${sustain} factories on tanks`;
  return `Economy: ${n('worker')} workers, capacity ${depots * WORKERS_PER_DEPOT} (${depots} depots x ${WORKERS_PER_DEPOT}) | ${n('commandCenter')} CC, ${n('barracks')} barracks, ${factories} factories | ${refineries} refineries, ${gasNote}`;
}

function formatArmyValue(mine: readonly ViewEntity[], enemy: readonly ViewEntity[]): string {
  const a = armyValue(mine);
  const b = armyValue(enemy);
  const ratio = b > 0 ? `${(a / b).toFixed(2)}x` : a > 0 ? 'unopposed' : 'no armies';
  const idle = mine.filter((e) => e.commandType === undefined).length;
  return `Army value (M+G cost): mine ${a} vs enemy ${b} (${ratio}). Mine: ${formatComposition(countByKind(mine))}, ${idle} idle`;
}

function formatMyBase(b: Base, enemyArmy: readonly ViewEntity[], cellPx: number): string {
  const threat = hostilesNear(b.center, enemyArmy, cellPx);
  const state = b.cc.underConstruction
    ? 'under construction'
    : threat > 0
      ? `UNDER ATTACK: ${threat} enemy within 18 cells`
      : 'safe';
  return `${b.label} CC#${b.cc.id} ${fmtCell(b.center)}: ${countKind(b, 'barracks')} barracks, ${countKind(b, 'factory')} factory, ${countKind(b, 'turret')} turret | ${state}`;
}

function idAt(e: ViewEntity, cellPx: number): string {
  return `${e.kind}#${e.id}${fmtCell(centerCell(e, cellPx))}`;
}

function formatEnemyBase(b: Base): string {
  const ids = (kind: string): string =>
    b.buildings
      .filter((e) => e.kind === kind)
      .map((e) => `#${e.id}`)
      .join(' ');
  const parts = [`${b.label} CC#${b.cc.id} ${fmtCell(b.center)} hp ${b.cc.hp}/${b.cc.maxHp}`];
  for (const kind of ['barracks', 'factory', 'turret']) {
    const list = ids(kind);
    if (list) parts.push(`${kind} ${list}`);
  }
  const eco = countKind(b, 'supplyDepot') + countKind(b, 'refinery');
  if (eco > 0) parts.push(`${eco} depots/refineries`);
  return parts.join(' | ');
}

function appendGroups(
  lines: string[],
  title: string,
  units: readonly ViewEntity[],
  hostiles: readonly ViewEntity[],
  cellPx: number,
  labels: string,
  myBases: readonly Base[] | null,
): void {
  const squads = buildSquads(units, hostiles, cellPx, labels);
  if (squads.length === 0) return;
  lines.push(title);
  for (const s of squads) {
    let tail = '';
    if (myBases === null) {
      tail = s.destination ? ` -> ${fmtCell(s.destination)}` : s.idle === s.unitIds.length ? ' idle' : '';
      if (s.hostilesNear > 0) tail += `, ${s.hostilesNear} enemy within 14 cells`;
    } else {
      const near = nearestBase(myBases, s.center);
      if (near) tail = `, ${near.dist} cells from my ${near.base.label}`;
      if (s.destination) tail += `, moving to ${fmtCell(s.destination)}`;
    }
    lines.push(
      `  ${s.label}: ${formatComposition(s.counts)} at ${fmtCell(s.center)} hp ${s.hpPct}%${tail}`,
    );
  }
}

function appendDirectives(
  lines: string[],
  view: GameView,
  history: readonly Directive[],
  myArmy: readonly ViewEntity[],
): void {
  const cellPx = view.mapInfo.cellPx;
  if (history.length === 0) {
    lines.push('Current directive: none yet (this is your first call).');
    return;
  }
  const current = history[history.length - 1];
  lines.push(
    `Current directive (set ${formatAgo(view.tick, current.setAtTick)} ago): ${directiveCore(current, cellPx)}${current.notes ? ` | note: ${current.notes}` : ''}`,
  );
  const resolved = resolveArmyTarget(current.armyTarget, view);
  if (resolved.cell) {
    const arrived = unitsWithin(myArmy, resolved.cell, ARRIVAL_CELLS, cellPx);
    lines.push(
      `  progress: ${arrived}/${myArmy.length} of my army within ${ARRIVAL_CELLS} cells of the target${resolved.entity ? `; target hp ${resolved.entity.hp}/${resolved.entity.maxHp}` : ''}`,
    );
  } else if (current.armyTarget.type === 'attack') {
    lines.push('  progress: the attack target is destroyed. Pick a new target.');
  }
  if (current.stagingPos) {
    const cell = pxToCell(current.stagingPos, cellPx);
    lines.push(
      `  staging: ${unitsWithin(myArmy, cell, 10, cellPx)}/${myArmy.length} gathered at ${fmtCell(cell)}`,
    );
  }
  const earlier: string[] = [];
  let last = current;
  for (let i = history.length - 2; i >= 0 && earlier.length < HISTORY_SHOWN; i--) {
    const d = history[i];
    if (sameDirective(d, last, cellPx)) continue;
    earlier.push(`${formatAgo(view.tick, d.setAtTick)} ago: ${directiveCore(d, cellPx)}`);
    last = d;
  }
  if (earlier.length > 0) lines.push(`Earlier: ${earlier.join(' <- ')}`);
}
