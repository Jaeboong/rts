import type { Directive } from '../agents/types';
import type { PromptContext } from '../prompt';
import type { GameView, ViewEntity } from '../types';

import {
  aggregateMilitary,
  militaryCentroid,
  selectMilitary,
} from './cluster';
import type { MilitaryCluster } from './cluster';
import { formatIncomeLine } from './income-line';
import { MINIMAP_COLS, MINIMAP_ROWS, renderMinimap } from './minimap';

const ARMY_KINDS: ReadonlySet<string> = new Set([
  'marine',
  'tank',
  'tank-light',
  'medic',
]);
const PRODUCTION_BUILDING_KINDS: ReadonlySet<string> = new Set([
  'commandCenter',
  'supplyDepot',
  'barracks',
  'factory',
  'turret',
  'refinery',
]);
const DEFENSIVE_BUILDING_KINDS: ReadonlySet<string> = new Set([
  'commandCenter',
  'turret',
]);
const ALL_BUILDING_KINDS: ReadonlySet<string> = new Set([
  'commandCenter',
  'supplyDepot',
  'barracks',
  'factory',
  'refinery',
  'turret',
]);

interface EconomyCounts {
  readonly workers: number;
  readonly ccs: number;
  readonly supplyDepots: number;
  readonly supplyDepotsFull: number;
  readonly barracks: number;
  readonly factories: number;
  readonly refineries: number;
  readonly idleProductionBuildings: number;
}

interface ArmyCounts {
  readonly marines: number;
  readonly tanks: number;
  readonly tankLights: number;
  readonly medics: number;
  readonly idleArmy: number;
}

interface EnemyCounts {
  readonly workers: number;
  readonly marines: number;
  readonly tanks: number;
  readonly buildings: number;
  readonly ccs: number;
  readonly defensive: number;
}

interface ResourceCounts {
  readonly minerals: number;
  readonly gas: number;
  readonly mineralNodesWithDepot: number;
  readonly expandableNodes: number;
}

/**
 * Strategic projection of the GameView for the Commander agent. Counts +
 * defensive_posture summary first, then per-entity building lists (so the
 * agent has real targetIds and cell coords for `attack` / `attackMove`),
 * then military cluster aggregates (centroid + front per kind — bounded
 * regardless of army size), then unclaimed mineral nodes for expansion,
 * then a downsampled minimap and the Commander's own past directives.
 *
 * Phase 68-A added the per-entity building lists, cluster aggregates,
 * unclaimed-node line, and minimap to fix the prompt-only blind spot
 * where Commander emitted attackMove pixel coords with no map awareness
 * and the army marched to empty cells.
 */
export function buildCommanderPrompt(
  view: GameView,
  ctx: PromptContext,
  directiveHistory: readonly Directive[],
): string {
  const lines: string[] = [];

  appendContextHeader(lines, ctx);

  lines.push(`Tick: ${view.tick}`);
  lines.push(`Minerals: ${view.resources.minerals}`);
  lines.push(`Gas: ${view.resources.gas}`);
  // Phase 68-C: surface per-min income + a warning when gas is starving.
  // Computed in buildView from world.incomeTracker (last 10s window).
  lines.push(formatIncomeLine(view));
  lines.push(
    `Map: ${view.mapInfo.w}x${view.mapInfo.h} cells (cellPx=${view.mapInfo.cellPx})`,
  );
  lines.push('');

  const econ = countEconomy(view.myEntities);
  lines.push(formatEconomy(econ));

  const army = countArmy(view.myEntities);
  lines.push(formatArmy(army));

  const enemy = countEnemy(view.visibleEnemies);
  lines.push(formatEnemy(enemy));

  const resources = countResources(view);
  lines.push(formatResources(resources));

  if (ctx.summary !== undefined) {
    lines.push(`Defensive posture: ${ctx.summary.defensivePosture}`);
  }

  lines.push('');

  appendBuildingsAndClusters(lines, view);
  appendUnclaimedMineralNodes(lines, view);
  appendMinimap(lines, view);

  if (ctx.recentEventsDetailed !== undefined) {
    lines.push('--- Recent combat (last 30s) ---');
    lines.push(ctx.recentEventsDetailed);
    lines.push('');
  } else if (ctx.recentEventsBrief !== undefined && ctx.recentEventsBrief !== 'no events') {
    lines.push('--- Recent combat (last call) ---');
    lines.push(ctx.recentEventsBrief);
    lines.push('');
  }

  lines.push(...formatDirectiveHistory(directiveHistory));
  lines.push('');

  lines.push(
    'Reply with a single Directive JSON object — no array, no markdown fences. Schema: { armyTarget, expansionPriority, productionFocus, defensePosture, notes?, buildHub? }. Optional `buildHub: {cellX, cellY}` (CELL coords, 0..255) designates where Production should cluster barracks/factory/turret.',
  );

  return lines.join('\n');
}

function appendContextHeader(lines: string[], ctx: PromptContext): void {
  if (ctx.recentEventsBrief !== undefined && ctx.recentEventsBrief !== 'no events') {
    lines.push('### Recent Events (last ~5s)');
    lines.push(ctx.recentEventsBrief);
    lines.push('');
  }
}

function appendBuildingsAndClusters(lines: string[], view: GameView): void {
  const cellPx = view.mapInfo.cellPx;

  const myBuildings = sortById(
    view.myEntities.filter((e) => ALL_BUILDING_KINDS.has(e.kind)),
  );
  lines.push(`My buildings (${myBuildings.length}):`);
  for (const e of myBuildings) {
    lines.push(`- ${formatEntity(e, cellPx)}`);
  }
  lines.push('');

  const enemyBuildings = sortById(
    view.visibleEnemies.filter((e) => ALL_BUILDING_KINDS.has(e.kind)),
  );
  lines.push(`Enemy buildings (${enemyBuildings.length}):`);
  for (const e of enemyBuildings) {
    lines.push(`- ${formatEntity(e, cellPx)}`);
  }
  lines.push('');

  // Cluster aggregates — bounded prompt size regardless of army count.
  // Front-of-cluster requires the OPPOSING centroid, so compute both first.
  const myMilitary = selectMilitary(view.myEntities);
  const enemyMilitary = selectMilitary(view.visibleEnemies);
  const myCentroid = militaryCentroid(myMilitary, cellPx);
  const enemyCentroid = militaryCentroid(enemyMilitary, cellPx);

  const myClusters = aggregateMilitary(
    myMilitary,
    cellPx,
    enemyCentroid ?? undefined,
  );
  lines.push('My military:');
  if (myClusters.length === 0) {
    lines.push('- (no military)');
  } else {
    for (const c of myClusters) {
      lines.push(`- ${formatCluster(c, enemyCentroid !== null)}`);
    }
    if (enemyCentroid === null) {
      lines.push('- (no enemy military visible — front cells omitted)');
    }
  }
  lines.push('');

  const enemyClusters = aggregateMilitary(
    enemyMilitary,
    cellPx,
    myCentroid ?? undefined,
  );
  // enemyDummy is excluded from cluster aggregation by spec; surface its
  // count separately so the agent still knows about static turret-style
  // dummies that aren't real military.
  const enemyDummies = view.visibleEnemies.filter(
    (e) => e.kind === 'enemyDummy',
  );
  lines.push('Enemy military:');
  if (enemyClusters.length === 0 && enemyDummies.length === 0) {
    lines.push('- (no enemy military visible)');
  } else {
    for (const c of enemyClusters) {
      lines.push(`- ${formatCluster(c, myCentroid !== null)}`);
    }
    if (enemyDummies.length > 0) {
      lines.push(`- enemyDummy count=${enemyDummies.length}`);
    }
  }
  lines.push('');
}

function appendUnclaimedMineralNodes(lines: string[], view: GameView): void {
  const cellPx = view.mapInfo.cellPx;
  // Match production-prompt.ts buildClaimedCellMap semantics — exact-cell
  // coloc check against own supplyDepot. Diverges from the 3-cell hypot
  // heuristic in countResources() below; the spec asks for this stricter
  // version specifically because it surfaces actual expansion targets.
  const claimedCells = new Set<string>();
  for (const e of view.myEntities) {
    if (e.kind !== 'supplyDepot') continue;
    if (e.cellX === undefined || e.cellY === undefined) continue;
    claimedCells.add(`${e.cellX},${e.cellY}`);
  }
  const unclaimed: ViewEntity[] = [];
  for (const e of view.visibleResources) {
    if (e.kind !== 'mineralNode') continue;
    const cellX = e.cellX ?? Math.floor(e.pos.x / cellPx);
    const cellY = e.cellY ?? Math.floor(e.pos.y / cellPx);
    if (claimedCells.has(`${cellX},${cellY}`)) continue;
    unclaimed.push(e);
  }
  lines.push('Mineral nodes (positions for expansion):');
  if (unclaimed.length === 0) {
    lines.push('- (none — all visible nodes are claimed)');
  } else {
    for (const e of sortById(unclaimed)) {
      const cellX = e.cellX ?? Math.floor(e.pos.x / cellPx);
      const cellY = e.cellY ?? Math.floor(e.pos.y / cellPx);
      lines.push(`- mineralNode at (${cellX},${cellY}) [unclaimed]`);
    }
  }
  lines.push('');
}

function appendMinimap(lines: string[], view: GameView): void {
  lines.push(
    `Minimap ${MINIMAP_COLS}x${MINIMAP_ROWS} (M=mine, E=enemy, R=resource, .=empty):`,
  );
  for (const row of renderMinimap(view)) lines.push(row);
  lines.push('');
}

function sortById(entities: readonly ViewEntity[]): ViewEntity[] {
  return [...entities].sort((a, b) => a.id - b.id);
}

function formatEntity(e: ViewEntity, cellPx: number): string {
  const cellX = e.cellX ?? Math.floor(e.pos.x / cellPx);
  const cellY = e.cellY ?? Math.floor(e.pos.y / cellPx);
  const flags: string[] = [];
  if (e.underConstruction) flags.push('underConstruction');
  const flagStr = flags.length > 0 ? ` [${flags.join(',')}]` : '';
  return `id=${e.id} ${e.kind} at (${cellX},${cellY}) hp=${e.hp}/${e.maxHp}${flagStr}`;
}

function formatCluster(c: MilitaryCluster, hasOpposing: boolean): string {
  // Capitalize the kind for the display line ("Marine cluster:") — matches
  // the spec's verification substring and reads more like prose.
  const label = c.kind.charAt(0).toUpperCase() + c.kind.slice(1);
  const head = `${label} cluster: ${c.count} units, centroid cell(${c.centroid.cellX},${c.centroid.cellY})`;
  if (c.front !== undefined) {
    return `${head}, front cell(${c.front.cellX},${c.front.cellY}) (front-most unit toward enemy)`;
  }
  if (!hasOpposing) {
    return `${head} (no enemy military visible)`;
  }
  return head;
}

function countEconomy(entities: readonly ViewEntity[]): EconomyCounts {
  let workers = 0;
  let ccs = 0;
  let supplyDepots = 0;
  let supplyDepotsFull = 0;
  let barracks = 0;
  let factories = 0;
  let refineries = 0;
  let idleProduction = 0;
  for (const e of entities) {
    if (e.kind === 'worker') workers++;
    else if (e.kind === 'commandCenter') {
      ccs++;
      if (!e.underConstruction && e.commandType === undefined) idleProduction++;
    } else if (e.kind === 'supplyDepot') {
      supplyDepots++;
      if (!e.underConstruction) supplyDepotsFull++;
    } else if (e.kind === 'barracks') {
      barracks++;
      if (!e.underConstruction && e.commandType === undefined) idleProduction++;
    } else if (e.kind === 'factory') {
      factories++;
      if (!e.underConstruction && e.commandType === undefined) idleProduction++;
    } else if (e.kind === 'refinery') {
      refineries++;
    }
  }
  return {
    workers,
    ccs,
    supplyDepots,
    supplyDepotsFull,
    barracks,
    factories,
    refineries,
    idleProductionBuildings: idleProduction,
  };
}

function countArmy(entities: readonly ViewEntity[]): ArmyCounts {
  let marines = 0;
  let tanks = 0;
  let tankLights = 0;
  let medics = 0;
  let idle = 0;
  for (const e of entities) {
    if (!ARMY_KINDS.has(e.kind)) continue;
    if (e.kind === 'marine') marines++;
    else if (e.kind === 'tank') tanks++;
    else if (e.kind === 'tank-light') tankLights++;
    else if (e.kind === 'medic') medics++;
    if (e.commandType === undefined) idle++;
  }
  return { marines, tanks, tankLights, medics, idleArmy: idle };
}

function countEnemy(entities: readonly ViewEntity[]): EnemyCounts {
  let workers = 0;
  let marines = 0;
  let tanks = 0;
  let buildings = 0;
  let ccs = 0;
  let defensive = 0;
  for (const e of entities) {
    if (e.kind === 'worker') workers++;
    else if (e.kind === 'marine') marines++;
    else if (e.kind === 'tank' || e.kind === 'tank-light') tanks++;
    if (PRODUCTION_BUILDING_KINDS.has(e.kind)) {
      buildings++;
      if (e.kind === 'commandCenter') ccs++;
    }
    if (DEFENSIVE_BUILDING_KINDS.has(e.kind)) defensive++;
  }
  return { workers, marines, tanks, buildings, ccs, defensive };
}

function countResources(view: GameView): ResourceCounts {
  let nodesWithDepot = 0;
  let expandable = 0;
  // mineralNode entries appear in visibleResources; depots appear in
  // myEntities. We approximate "node has depot" by colocation: if any owned
  // supplyDepot sits within ~3 cells of the node, treat it as claimed. Rough
  // but matches the heuristic Commander needs (count of "active patches").
  const cellPx = view.mapInfo.cellPx;
  const depots: { x: number; y: number }[] = [];
  for (const e of view.myEntities) {
    if (e.kind !== 'supplyDepot') continue;
    depots.push({ x: e.pos.x, y: e.pos.y });
  }
  for (const e of view.visibleResources) {
    if (e.kind !== 'mineralNode') continue;
    let claimed = false;
    for (const d of depots) {
      const dxCells = (d.x - e.pos.x) / cellPx;
      const dyCells = (d.y - e.pos.y) / cellPx;
      if (Math.hypot(dxCells, dyCells) <= 3) {
        claimed = true;
        break;
      }
    }
    if (claimed) nodesWithDepot++;
    else expandable++;
  }
  return {
    minerals: view.resources.minerals,
    gas: view.resources.gas,
    mineralNodesWithDepot: nodesWithDepot,
    expandableNodes: expandable,
  };
}

function formatEconomy(c: EconomyCounts): string {
  return `Economy: workers=${c.workers}, CCs=${c.ccs}, supplyDepots=${c.supplyDepots} (${c.supplyDepotsFull} full), barracks=${c.barracks}, factory=${c.factories}, refineries=${c.refineries}, idle production buildings=${c.idleProductionBuildings}`;
}

function formatArmy(c: ArmyCounts): string {
  return `Army: marines=${c.marines}, tanks=${c.tanks}, tank-lights=${c.tankLights}, medics=${c.medics}. idle_army=${c.idleArmy}.`;
}

function formatEnemy(c: EnemyCounts): string {
  return `Visible enemies: workers=${c.workers}, marines=${c.marines}, tanks=${c.tanks}, buildings=${c.buildings} (CC=${c.ccs}, defensive=${c.defensive})`;
}

function formatResources(c: ResourceCounts): string {
  return `Resources: minerals=${c.minerals} (unspent), gas=${c.gas} (unspent). Mineral nodes (with depot)=${c.mineralNodesWithDepot}, expandable=${c.expandableNodes} (raw nodes without depot in claimable range).`;
}

function formatDirectiveHistory(history: readonly Directive[]): readonly string[] {
  const lines: string[] = [];
  if (history.length === 0) {
    lines.push('--- Your past directives ---');
    lines.push('(none yet — this is your first call)');
    return lines;
  }
  lines.push(`--- Your last ${history.length} directives ---`);
  for (const d of history) {
    lines.push(formatDirectiveLine(d));
  }
  return lines;
}

function formatDirectiveLine(d: Directive): string {
  const target = formatArmyTarget(d.armyTarget);
  const hub =
    d.buildHub !== undefined
      ? ` / hub=(${d.buildHub.cellX},${d.buildHub.cellY})`
      : '';
  return `@tick ${d.setAtTick}: ${target} / focus=${d.productionFocus} / expansion=${d.expansionPriority} / posture=${d.defensePosture}${hub}`;
}

function formatArmyTarget(t: Directive['armyTarget']): string {
  switch (t.type) {
    case 'attack':
      return `attack(${t.targetId})`;
    case 'attackMove':
      return `attackMove(${t.pos.x},${t.pos.y})`;
    case 'defend':
      return 'defend';
    case 'idle':
      return 'idle';
  }
}
