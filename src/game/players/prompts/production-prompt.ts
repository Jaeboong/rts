import { formatBuildOrderPhase } from '../build-order-tracker';
import { formatDecisionHistory } from '../decision-history';
import type { Directive } from '../agents/types';
import type { PromptContext } from '../prompt';
import { formatStateSummary } from '../state-summary';
import type { GameView, ViewEntity } from '../types';

import { formatIncomeLine } from './income-line';
import {
  computeRefineryRatio,
  computeWorkerSaturation,
  formatRefineryLine,
  formatSaturationLine,
} from './production-prompt-callouts';

const WORKER_KINDS: ReadonlySet<string> = new Set(['worker']);
const BUILDING_KINDS: ReadonlySet<string> = new Set([
  'commandCenter',
  'supplyDepot',
  'barracks',
  'factory',
  'turret',
  'refinery',
]);
const RESOURCE_NODE_KINDS: ReadonlySet<string> = new Set([
  'mineralNode',
  'gasGeyser',
]);

interface MilitaryCounts {
  readonly marines: number;
  readonly tanks: number;
  readonly tankLights: number;
  readonly medics: number;
}

/**
 * Production-domain projection of the GameView. The Production agent owns
 * workers, buildings, and gather/build/produce/setRally commands; military
 * units appear as count summaries only — they are the Combat agent's domain
 * and the prompt deliberately omits per-unit IDs to discourage cross-domain
 * directives.
 */
export function buildProductionPrompt(
  view: GameView,
  ctx: PromptContext,
  directive: Directive,
): string {
  const lines: string[] = [];
  appendContextSections(lines, ctx);

  lines.push(`Tick: ${view.tick}`);
  lines.push(`Minerals: ${view.resources.minerals}`);
  lines.push(`Gas: ${view.resources.gas}`);
  // Phase 68-D Item 6: production agent had no income visibility — Item 5's
  // refinery-ratio rule is meaningless if the agent can't see where gas is
  // actually flowing. Reuses the commander-prompt formatter via shared module.
  lines.push(formatIncomeLine(view));
  lines.push(
    `Map: ${view.mapInfo.w}x${view.mapInfo.h} cells (cellPx=${view.mapInfo.cellPx})`,
  );
  lines.push('');

  // Phase 68-D Item 4: explicit Workers/Saturation line so the agent stops
  // producing workers when there are no nodes to claim. 6× depots is the
  // saturation ceiling; below = "room for more", above = OVER-SATURATED.
  lines.push(formatSaturationLine(computeWorkerSaturation(view.myEntities)));

  // Phase 68-D Item 8: refinery:factory ratio line. Without this the agent
  // mistakes a transient gas surplus for "no need for refineries" — when
  // factories ramp the surplus collapses overnight. Math is FACTORY:REFINERY,
  // not raw gas income.
  const refineryLine = formatRefineryLine(computeRefineryRatio(view.myEntities));
  if (refineryLine !== null) lines.push(refineryLine);
  lines.push('');

  const partition = partitionMyEntities(view.myEntities);
  const enemyPartition = partitionEnemyEntities(view.visibleEnemies);

  lines.push(`My workers (${partition.workers.length}):`);
  for (const e of sortById(partition.workers)) {
    lines.push(`- ${formatWorker(e, view.mapInfo.cellPx)}`);
  }
  lines.push('');

  lines.push(`My buildings (${partition.buildings.length}):`);
  for (const e of sortById(partition.buildings)) {
    lines.push(`- ${formatBuilding(e, view.mapInfo.cellPx)}`);
  }
  lines.push('');

  // Phase 68-C: idle production callout. The agent was missing factories
  // buried in long building lists ("12 o'clock factories never produce");
  // surfacing the focused list makes "the next thing to do" unmissable.
  const idleProducers = collectIdleProducers(partition.buildings);
  if (idleProducers.length > 0) {
    lines.push(
      `🚨 Idle production NOW (${idleProducers.length}): ${idleProducers.join(', ')}`,
    );
    lines.push(
      '   You MUST emit `produce` for each of these (or skip with explicit reason).',
    );
    lines.push('');
  }

  lines.push(formatMilitaryCounts('My military', partition.militaryCounts));
  lines.push('');

  lines.push(`Visible enemy buildings (${enemyPartition.buildings.length}):`);
  for (const e of sortById(enemyPartition.buildings)) {
    lines.push(`- ${formatEntityBasic(e, view.mapInfo.cellPx)}`);
  }
  lines.push('');

  lines.push(
    formatMilitaryCounts('Visible enemy military', enemyPartition.militaryCounts),
  );
  lines.push('');

  // Build a cell→kind index for own supplyDepot / refinery so we can mark
  // colocated mineralNodes / gasGeysers as "claimed" — this is what stops the
  // agent from re-issuing build for an already-built depot.
  const claimedMap = buildClaimedCellMap(partition.buildings);

  const mineralNodes = view.visibleResources.filter((e) => e.kind === 'mineralNode');
  lines.push(`Mineral nodes (${mineralNodes.length}):`);
  for (const e of sortById(mineralNodes)) {
    lines.push(`- ${formatResourceNode(e, view.mapInfo.cellPx, claimedMap)}`);
  }
  lines.push('');

  const gasGeysers = view.visibleResources.filter((e) => e.kind === 'gasGeyser');
  lines.push(`Gas geysers (${gasGeysers.length}):`);
  for (const e of sortById(gasGeysers)) {
    lines.push(`- ${formatResourceNode(e, view.mapInfo.cellPx, claimedMap)}`);
  }
  lines.push('');

  // Phase 68-C: focused list of uncovered nearby geysers + nearest CC. Same
  // motivation as the idle-production callout — the agent was missing geysers
  // buried in the full geyser list, leading to "only ONE refinery ever".
  const uncovered = collectUncoveredGeysers(
    gasGeysers,
    partition.buildings,
    claimedMap,
    view.mapInfo.cellPx,
  );
  if (uncovered.length > 0) {
    lines.push(
      `🚨 Uncovered geysers within reach (${uncovered.length}): ${uncovered.join(', ')}`,
    );
    lines.push('   Build refinery on each. Cost: 100 minerals each.');
    lines.push('');
  }

  lines.push(...formatDirectiveBlock(directive));
  lines.push('');

  lines.push(
    'Reply with a JSON array of production-domain commands (gather/build/produce/setRally only).',
  );

  return lines.join('\n');
}

interface MyPartition {
  readonly workers: readonly ViewEntity[];
  readonly buildings: readonly ViewEntity[];
  readonly militaryCounts: MilitaryCounts;
}

function partitionMyEntities(entities: readonly ViewEntity[]): MyPartition {
  const workers: ViewEntity[] = [];
  const buildings: ViewEntity[] = [];
  let marines = 0;
  let tanks = 0;
  let tankLights = 0;
  let medics = 0;
  for (const e of entities) {
    if (WORKER_KINDS.has(e.kind)) workers.push(e);
    else if (BUILDING_KINDS.has(e.kind)) buildings.push(e);
    else if (e.kind === 'marine') marines++;
    else if (e.kind === 'tank') tanks++;
    else if (e.kind === 'tank-light') tankLights++;
    else if (e.kind === 'medic') medics++;
  }
  return {
    workers,
    buildings,
    militaryCounts: { marines, tanks, tankLights, medics },
  };
}

interface EnemyPartition {
  readonly buildings: readonly ViewEntity[];
  readonly militaryCounts: MilitaryCounts;
}

function partitionEnemyEntities(entities: readonly ViewEntity[]): EnemyPartition {
  const buildings: ViewEntity[] = [];
  let marines = 0;
  let tanks = 0;
  let tankLights = 0;
  let medics = 0;
  for (const e of entities) {
    if (BUILDING_KINDS.has(e.kind)) buildings.push(e);
    else if (e.kind === 'marine') marines++;
    else if (e.kind === 'tank') tanks++;
    else if (e.kind === 'tank-light') tankLights++;
    else if (e.kind === 'medic') medics++;
  }
  return { buildings, militaryCounts: { marines, tanks, tankLights, medics } };
}

function sortById(entities: readonly ViewEntity[]): ViewEntity[] {
  return [...entities].sort((a, b) => a.id - b.id);
}

function formatMilitaryCounts(label: string, c: MilitaryCounts): string {
  return `${label}: marines=${c.marines}, tanks=${c.tanks}, tank-lights=${c.tankLights}, medics=${c.medics}`;
}

function formatWorker(e: ViewEntity, cellPx: number): string {
  const cellX = e.cellX ?? Math.floor(e.pos.x / cellPx);
  const cellY = e.cellY ?? Math.floor(e.pos.y / cellPx);
  const flags: string[] = [];
  if (e.commandType === 'build') flags.push('building');
  if (e.commandType === 'gather') flags.push('gathering');
  if (e.underConstruction) flags.push('underConstruction');
  const flagStr = flags.length > 0 ? ` [${flags.join(',')}]` : '';
  return `id=${e.id} ${e.kind} at (${cellX},${cellY}) hp=${e.hp}/${e.maxHp}${flagStr}`;
}

function formatBuilding(e: ViewEntity, cellPx: number): string {
  const cellX = e.cellX ?? Math.floor(e.pos.x / cellPx);
  const cellY = e.cellY ?? Math.floor(e.pos.y / cellPx);
  const flags: string[] = [];
  if (e.underConstruction) flags.push('underConstruction');
  const flagStr = flags.length > 0 ? ` [${flags.join(',')}]` : '';
  return `id=${e.id} ${e.kind} at (${cellX},${cellY}) hp=${e.hp}/${e.maxHp}${flagStr}`;
}

function formatEntityBasic(e: ViewEntity, cellPx: number): string {
  const cellX = e.cellX ?? Math.floor(e.pos.x / cellPx);
  const cellY = e.cellY ?? Math.floor(e.pos.y / cellPx);
  return `id=${e.id} ${e.kind} at (${cellX},${cellY}) hp=${e.hp}/${e.maxHp}`;
}

function formatResourceNode(
  e: ViewEntity,
  cellPx: number,
  claimedMap: ReadonlyMap<string, string>,
): string {
  if (!RESOURCE_NODE_KINDS.has(e.kind)) {
    return formatEntityBasic(e, cellPx);
  }
  const cellX = e.cellX ?? Math.floor(e.pos.x / cellPx);
  const cellY = e.cellY ?? Math.floor(e.pos.y / cellPx);
  const claimedBy = claimedMap.get(cellKey(cellX, cellY));
  // Mark colocation status so the agent skips re-issuing build for an
  // already-claimed node and only targets unclaimed ones.
  let status: string;
  if (e.kind === 'mineralNode') {
    status = claimedBy === 'supplyDepot' ? '[supplyDepot built]' : '[unclaimed]';
  } else {
    status = claimedBy === 'refinery' ? '[refinery built]' : '[unclaimed]';
  }
  return `id=${e.id} ${e.kind} at (${cellX},${cellY}) ${status}`;
}

function cellKey(cellX: number, cellY: number): string {
  return `${cellX},${cellY}`;
}

function buildClaimedCellMap(
  buildings: readonly ViewEntity[],
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const b of buildings) {
    if (b.kind !== 'supplyDepot' && b.kind !== 'refinery') continue;
    if (b.cellX === undefined || b.cellY === undefined) continue;
    map.set(cellKey(b.cellX, b.cellY), b.kind);
  }
  return map;
}

const PRODUCER_KINDS: ReadonlySet<string> = new Set([
  'commandCenter',
  'barracks',
  'factory',
]);

// Phase 68-C: return one "kind#id" string per non-underConstruction
// commandCenter/barracks/factory that has no current command (commandType
// here marks the production agent's "in flight" state — same field used by
// the existing economy counts to derive idleProductionBuildings).
function collectIdleProducers(buildings: readonly ViewEntity[]): string[] {
  const out: string[] = [];
  for (const b of sortById(buildings)) {
    if (!PRODUCER_KINDS.has(b.kind)) continue;
    if (b.underConstruction) continue;
    if (b.commandType !== undefined) continue;
    out.push(`${b.kind}#${b.id}`);
  }
  return out;
}

// Phase 68-C: list uncovered gasGeysers within ≤20 cells (Chebyshev) of
// any of OUR commandCenters — matches the 20-cell rule used everywhere else
// in the production prompt ("own base territory"). Each entry annotates
// the geyser's cell coords AND the nearest CC id so the agent can immediately
// pick a worker from that CC's region.
const REACH_CELLS = 20;

function collectUncoveredGeysers(
  geysers: readonly ViewEntity[],
  buildings: readonly ViewEntity[],
  claimedMap: ReadonlyMap<string, string>,
  cellPx: number,
): string[] {
  const ccs: { id: number; cellX: number; cellY: number }[] = [];
  for (const b of buildings) {
    if (b.kind !== 'commandCenter') continue;
    if (b.underConstruction) continue;
    const cx = b.cellX ?? Math.floor(b.pos.x / cellPx);
    const cy = b.cellY ?? Math.floor(b.pos.y / cellPx);
    ccs.push({ id: b.id, cellX: cx, cellY: cy });
  }
  if (ccs.length === 0) return [];
  const out: string[] = [];
  for (const e of sortById(geysers)) {
    const cellX = e.cellX ?? Math.floor(e.pos.x / cellPx);
    const cellY = e.cellY ?? Math.floor(e.pos.y / cellPx);
    if (claimedMap.get(cellKey(cellX, cellY)) === 'refinery') continue;
    let nearest: { id: number; dist: number } | null = null;
    for (const cc of ccs) {
      // Chebyshev distance — same metric used by Action C's "within 20 cells
      // of any CC" rule. Diverges from Manhattan elsewhere by one cell at
      // most; close enough for a callout, exact distance can be re-derived
      // by the agent from the printed coords if needed.
      const d = Math.max(Math.abs(cellX - cc.cellX), Math.abs(cellY - cc.cellY));
      if (d <= REACH_CELLS && (nearest === null || d < nearest.dist)) {
        nearest = { id: cc.id, dist: d };
      }
    }
    if (nearest === null) continue;
    out.push(
      `gasGeyser#${e.id} at (${cellX},${cellY}) near CC#${nearest.id}`,
    );
  }
  return out;
}

function formatDirectiveBlock(d: Directive): readonly string[] {
  const lines: string[] = [];
  lines.push(`--- Commander's Directive ---`);
  if (d.setAtTick === -1) {
    lines.push('(no directive yet — using defaults)');
    return lines;
  }
  lines.push(`productionFocus: ${d.productionFocus}`);
  lines.push(`expansionPriority: ${d.expansionPriority}`);
  lines.push(`defensePosture: ${d.defensePosture}`);
  if (d.notes !== undefined && d.notes.length > 0) {
    lines.push(`notes: ${d.notes}`);
  }
  if (d.buildHub !== undefined) {
    lines.push(
      `buildHub: cellX=${d.buildHub.cellX}, cellY=${d.buildHub.cellY} (cluster barracks/factory within 12 cells)`,
    );
  }
  lines.push(`setAtTick: ${d.setAtTick}`);
  return lines;
}

// WHY copy of prompt.ts.appendContextSections (private there): keep the only
// section-order source-of-truth on the parent prompt while avoiding a wider
// API surface change during concurrent 64-B/64-C edits. Combat prompt will
// likely copy the same in 64-C.
function appendContextSections(lines: string[], ctx: PromptContext): void {
  if (ctx.rallyWarnings && ctx.rallyWarnings.length > 0) {
    lines.push('### Rally Postmortem (last 60s)');
    for (const w of ctx.rallyWarnings) lines.push(w);
    lines.push('');
  }
  if (ctx.recentEventsBrief) {
    lines.push('### Recent Events (last ~5s)');
    lines.push(ctx.recentEventsBrief);
    lines.push('');
  }
  if (ctx.recentEventsDetailed) {
    lines.push('### Detailed Combat Report (last 30s)');
    lines.push(ctx.recentEventsDetailed);
    lines.push('');
  }
  if (ctx.summary) {
    lines.push('--- Synthesized State ---');
    lines.push(formatStateSummary(ctx.summary, ctx.mode ?? 'directive'));
    lines.push('');
  }
  if (ctx.phase) {
    lines.push('--- Current Build Phase ---');
    lines.push(formatBuildOrderPhase(ctx.phase));
    lines.push('');
  }
  if (ctx.decisions && ctx.decisions.length > 0) {
    lines.push(`--- Your last ${ctx.decisions.length} decisions ---`);
    lines.push(formatDecisionHistory(ctx.decisions));
    lines.push('');
  }
  if (ctx.notes && ctx.notes.length > 0) {
    lines.push('--- Notes ---');
    for (const n of ctx.notes) lines.push(`- ${n}`);
    lines.push('');
  }
}
