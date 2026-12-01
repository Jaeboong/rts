import type { BuildingKind } from '../../../types';
import type { Directive } from '../agents/types';
import type { GameView, ViewEntity } from '../types';

import { groupBases, hostilesNear, type Base } from './bases';
import { WORKERS_PER_DEPOT, appendFeedback, formatHeader } from './common';
import { GAS_PER_REFINERY_PER_MIN, factoriesSustained } from './costs';
import {
  MILITARY_KINDS,
  countByKind,
  formatComposition,
  type Cell,
} from './geometry';
import { goalProgress } from './muster';
import { expansionSites, findBuildSites, unclaimedInReach } from './sites';

export const MAX_QUEUE_DEPTH = 3;
const SITES_PER_KIND = 2;

export interface ProductionPromptInput {
  readonly feedback?: readonly string[];
}

// Menu-style view: the engine works out what is legal (free producers, nodes
// in reach, placeable sites, capacity) and the model only chooses among it.
export function buildProductionPrompt(
  view: GameView,
  directive: Directive,
  input: ProductionPromptInput = {},
): string {
  const cellPx = view.mapInfo.cellPx;
  const my = view.myEntities;
  const { bases } = groupBases(my, cellPx, 'B');
  const enemyArmy = view.visibleEnemies.filter((e) => MILITARY_KINDS.has(e.kind));

  const lines: string[] = [formatHeader(view)];
  lines.push(formatDirective(directive));
  lines.push('');

  appendProducers(lines, my);
  lines.push(formatWorkers(my));
  lines.push(formatGas(my));
  const myArmy = my.filter((e) => MILITARY_KINDS.has(e.kind));
  lines.push(
    `Army: mine ${formatComposition(countByKind(myArmy))} | enemy ${formatComposition(countByKind(enemyArmy))}`,
  );
  if (directive.armyGoal) {
    const g = goalProgress(directive.armyGoal, myArmy);
    lines.push(
      `Army goal (commander): ${g.text}${g.met ? ' -> met' : ' -> produce the shortfall first'}`,
    );
  }
  lines.push('');

  appendBuildable(lines, view, directive, bases, enemyArmy);
  appendFeedback(lines, input.feedback);
  return lines.join('\n');
}

function formatDirective(d: Directive): string {
  if (d.setAtTick === -1) {
    return 'Directive: none yet. Default plan: depots on home nodes, workers to capacity, barracks, marines, refinery, factory.';
  }
  const parts = [
    `focus ${d.productionFocus}`,
    `expansion ${d.expansionPriority}`,
    `posture ${d.defensePosture}`,
  ];
  if (d.buildHub) parts.push(`hub (${d.buildHub.cellX},${d.buildHub.cellY})`);
  if (d.notes) parts.push(`note: ${d.notes}`);
  return `Directive: ${parts.join(' | ')}`;
}

function producerLabel(b: ViewEntity): string {
  const q = b.queueLength ?? 0;
  if (q === 0) return `#${b.id} q0`;
  const head = b.producing
    ? ` ${b.producing} ${Math.ceil(b.producingRemainingSec ?? 0)}s`
    : '';
  return `#${b.id} q${q}${head}`;
}

function appendProducers(lines: string[], my: readonly ViewEntity[]): void {
  lines.push(`Producers (q = units queued, max ${MAX_QUEUE_DEPTH} each):`);
  const building: string[] = [];
  for (const kind of ['commandCenter', 'barracks', 'factory']) {
    const ready: string[] = [];
    for (const b of my) {
      if (b.kind !== kind) continue;
      if (b.underConstruction) {
        building.push(`${kind} #${b.id}`);
        continue;
      }
      ready.push(producerLabel(b));
    }
    lines.push(`  ${kind}: ${ready.length > 0 ? ready.join(' | ') : 'none'}`);
  }
  if (building.length > 0) lines.push(`  under construction: ${building.join(', ')}`);
}

function formatWorkers(my: readonly ViewEntity[]): string {
  const workers = my.filter((e) => e.kind === 'worker');
  const depots = my.filter((e) => e.kind === 'supplyDepot' && !e.underConstruction).length;
  const cap = depots * WORKERS_PER_DEPOT;
  const idle = workers.filter((e) => e.commandType === undefined).length;
  const head = `Workers: ${workers.length} (${idle} idle), capacity ${cap} = ${depots} depots x ${WORKERS_PER_DEPOT}`;
  if (workers.length > cap) {
    return `${head}. OVER capacity by ${workers.length - cap}: build depots, do not produce workers.`;
  }
  return `${head}. Room for ${cap - workers.length} more.`;
}

function formatGas(my: readonly ViewEntity[]): string {
  const refineries = my.filter((e) => e.kind === 'refinery' && !e.underConstruction).length;
  const factories = my.filter((e) => e.kind === 'factory').length;
  const sustain = factoriesSustained(refineries);
  const head = `Gas: ${refineries} refineries = ${refineries * GAS_PER_REFINERY_PER_MIN}/min, enough for ${sustain} factories building tanks back to back; you have ${factories}`;
  return factories > sustain ? `${head}. SHORT: build refineries or use spare factories less.` : `${head}.`;
}

function fmtSites(cells: readonly Cell[]): string {
  return cells.map((c) => `[${c.cellX},${c.cellY}]`).join(' ');
}

function baseLabel(bases: readonly Base[], ccId: number): string {
  return bases.find((b) => b.cc.id === ccId)?.label ?? '?';
}

function appendBuildable(
  lines: string[],
  view: GameView,
  directive: Directive,
  bases: readonly Base[],
  enemyArmy: readonly ViewEntity[],
): void {
  const cellPx = view.mapInfo.cellPx;
  lines.push('Buildable now (use these ids and cells exactly):');
  const nodes = unclaimedInReach(view, 'mineralNode');
  const geysers = unclaimedInReach(view, 'gasGeyser');
  lines.push(
    `  supplyDepot on node: ${nodes.length > 0 ? nodes.map((s) => `#${s.node.id} ${baseLabel(bases, s.ccId)}`).join(' | ') : 'none in reach'}`,
  );
  lines.push(
    `  refinery on geyser: ${geysers.length > 0 ? geysers.map((s) => `#${s.node.id} ${baseLabel(bases, s.ccId)}`).join(' | ') : 'none in reach'}`,
  );

  const anchor: Cell | null = directive.buildHub
    ? { cellX: directive.buildHub.cellX, cellY: directive.buildHub.cellY }
    : bases.length > 0
      ? bases[0].center
      : null;
  if (anchor !== null) {
    const where = directive.buildHub ? 'near hub' : `near ${bases[0].label}`;
    const kinds: readonly BuildingKind[] = ['barracks', 'factory'];
    for (const kind of kinds) {
      const sites = findBuildSites(view, kind, anchor, SITES_PER_KIND);
      if (sites.length > 0) lines.push(`  ${kind} cell ${where}: ${fmtSites(sites)}`);
    }
  }
  const turretSpots: string[] = [];
  for (const b of bases) {
    const threatened = hostilesNear(b.center, enemyArmy, cellPx) > 0;
    if (directive.defensePosture !== 'turtle' && !threatened) continue;
    const [site] = findBuildSites(view, 'turret', b.center, 1);
    if (site) turretSpots.push(`${b.label} [${site.cellX},${site.cellY}]`);
  }
  if (turretSpots.length > 0) lines.push(`  turret cell: ${turretSpots.join(' | ')}`);

  const sites = expansionSites(view).filter((s) => s.ccCell !== null);
  if (sites.length > 0 && directive.expansionPriority !== 'hold') {
    lines.push(
      `  commandCenter cell: ${sites
        .map((s) => `${s.label} [${s.ccCell?.cellX},${s.ccCell?.cellY}] (${s.nodes} nodes, ${s.enemiesNear} enemy nearby)`)
        .join(' | ')}`,
    );
  }
}
