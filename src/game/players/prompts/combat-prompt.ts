import type { Directive } from '../agents/types';
import { formatDecisionHistory } from '../decision-history';
import type { PromptContext } from '../prompt';
import type { GameView, ViewEntity } from '../types';

import { MINIMAP_COLS, MINIMAP_ROWS, renderMinimap } from './minimap';

const MILITARY_KINDS: ReadonlySet<string> = new Set([
  'marine',
  'tank',
  'tank-light',
  'medic',
]);
const ALL_BUILDING_KINDS: ReadonlySet<string> = new Set([
  'commandCenter',
  'supplyDepot',
  'barracks',
  'factory',
  'refinery',
  'turret',
]);
const PRODUCTION_BUILDING_KINDS: ReadonlySet<string> = new Set([
  'commandCenter',
  'supplyDepot',
  'barracks',
  'factory',
  'refinery',
]);
const ENEMY_MILITARY_KINDS: ReadonlySet<string> = new Set([
  'marine',
  'tank',
  'tank-light',
  'enemyDummy',
]);

// Phase 65 — under_attack alarm tunables.
// PROXIMITY_CELLS = 10 matches the marine attackRange (10 cells); any closer
// and the enemy is already within firing range of our entity.
// MAX_ALARMS caps the alarm list at 5 to keep prompt size predictable.
const UNDER_ATTACK_PROXIMITY_CELLS = 10;
const UNDER_ATTACK_MAX_ALARMS = 5;

/**
 * Combat-only projection of the GameView. Worker entities, mineral/gas nodes,
 * and production buildings (depots / barracks / factories / refineries) are
 * intentionally OMITTED — Combat agent commands only military units, so seeing
 * the economy is just prompt noise. A single Economy summary line preserves
 * the situational awareness without enumerating worker IDs.
 *
 * Final section is the Commander's Directive — Combat reads armyTarget /
 * defensePosture out of this and translates them into move/attack/attackMove
 * commands.
 */
export function buildCombatPrompt(
  view: GameView,
  ctx: PromptContext,
  directive: Directive,
): string {
  const lines: string[] = [];

  appendContextHeader(lines, ctx);

  lines.push(`Tick: ${view.tick}`);
  lines.push(`Minerals: ${view.resources.minerals}`);
  lines.push(`Gas: ${view.resources.gas}`);
  lines.push(`Map: ${view.mapInfo.w}x${view.mapInfo.h} cells (cellPx=${view.mapInfo.cellPx})`);
  lines.push('');

  // Phase 65 — under_attack alarms FIRST so combat sees threats before unit lists.
  appendUnderAttackAlarms(lines, view);

  const myMilitary = sortById(view.myEntities.filter((e) => MILITARY_KINDS.has(e.kind)));
  lines.push(`My military (${myMilitary.length}):`);
  for (const e of myMilitary) {
    lines.push(`- ${formatEntity(e, view.mapInfo.cellPx)}`);
  }
  lines.push('');

  const myBuildings = sortById(
    view.myEntities.filter((e) => ALL_BUILDING_KINDS.has(e.kind)),
  );
  lines.push(
    `My buildings (${myBuildings.length}) (read-only — production agent owns these, you cannot command them):`,
  );
  for (const e of myBuildings) {
    lines.push(`- ${formatEntity(e, view.mapInfo.cellPx)}`);
  }
  lines.push('');

  const enemyMilitary = sortById(
    view.visibleEnemies.filter(
      (e) => MILITARY_KINDS.has(e.kind) || e.kind === 'enemyDummy',
    ),
  );
  lines.push(`Enemy military (${enemyMilitary.length}):`);
  for (const e of enemyMilitary) {
    lines.push(`- ${formatEntity(e, view.mapInfo.cellPx)}`);
  }
  lines.push('');

  const enemyBuildings = sortById(
    view.visibleEnemies.filter((e) => isBuildingKind(e.kind)),
  );
  lines.push(`Enemy buildings (${enemyBuildings.length}):`);
  for (const e of enemyBuildings) {
    lines.push(`- ${formatEntity(e, view.mapInfo.cellPx)}`);
  }
  lines.push('');

  // Phase 68-A — turrets are obstacles to avoid; surface them on a focused
  // line so the agent doesn't have to scan the buildings list to find them.
  const enemyTurrets = enemyBuildings.filter((e) => e.kind === 'turret');
  lines.push(`Enemy turrets (${enemyTurrets.length}):`);
  for (const e of enemyTurrets) {
    lines.push(`- ${formatEntity(e, view.mapInfo.cellPx)}`);
  }
  lines.push('');

  lines.push(formatEconomySummary(view));
  lines.push('');

  lines.push(`Minimap ${MINIMAP_COLS}x${MINIMAP_ROWS} (M=mine, E=enemy, R=resource, .=empty):`);
  for (const row of renderMinimap(view)) lines.push(row);
  lines.push('');

  appendDecisionsAndNotes(lines, ctx);

  appendDirective(lines, directive);

  lines.push('');
  lines.push('Reply with a JSON array of military commands (move/attack/attackMove on non-worker units only).');
  return lines.join('\n');
}

function appendContextHeader(lines: string[], ctx: PromptContext): void {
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
}

function appendDecisionsAndNotes(lines: string[], ctx: PromptContext): void {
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

// Phase 65 — emit a top-N "under_attack" list. For each our entity, count the
// nearest enemy military unit within UNDER_ATTACK_PROXIMITY_CELLS; entities
// with at least one near-enemy become alarms. Sorted by closest enemy first
// (most urgent), capped at UNDER_ATTACK_MAX_ALARMS lines. If none qualify,
// the section is suppressed entirely to avoid prompt noise.
function appendUnderAttackAlarms(lines: string[], view: GameView): void {
  const cellPx = view.mapInfo.cellPx;
  const enemies = view.visibleEnemies.filter((e) =>
    ENEMY_MILITARY_KINDS.has(e.kind),
  );
  if (enemies.length === 0) return;

  interface Alarm {
    readonly entity: ViewEntity;
    readonly nearestDist: number;
    readonly count: number;
    readonly nearestKind: string;
  }
  const alarms: Alarm[] = [];
  for (const own of view.myEntities) {
    if (own.kind === 'mineralNode' || own.kind === 'gasGeyser') continue;
    let count = 0;
    let nearestDist = Infinity;
    let nearestKind = '';
    // own.pos is the building center (entities.ts uses footprint center for
    // buildings; for units it's the unit position). Either way pos is the
    // correct anchor for cell-distance math.
    for (const enemy of enemies) {
      const dxCells = (enemy.pos.x - own.pos.x) / cellPx;
      const dyCells = (enemy.pos.y - own.pos.y) / cellPx;
      const distCells = Math.sqrt(dxCells * dxCells + dyCells * dyCells);
      if (distCells > UNDER_ATTACK_PROXIMITY_CELLS) continue;
      count += 1;
      if (distCells < nearestDist) {
        nearestDist = distCells;
        nearestKind = enemy.kind;
      }
    }
    if (count > 0) {
      alarms.push({ entity: own, nearestDist, count, nearestKind });
    }
  }
  if (alarms.length === 0) return;
  alarms.sort((a, b) => a.nearestDist - b.nearestDist);
  const cap = Math.min(UNDER_ATTACK_MAX_ALARMS, alarms.length);
  for (let i = 0; i < cap; i++) {
    const a = alarms[i];
    const cellX = a.entity.cellX ?? Math.floor(a.entity.pos.x / cellPx);
    const cellY = a.entity.cellY ?? Math.floor(a.entity.pos.y / cellPx);
    const distInt = Math.round(a.nearestDist);
    lines.push(
      `⚠️ under_attack: ${a.entity.kind} #${a.entity.id} at (${cellX},${cellY}) — ${a.count} enemy ${a.nearestKind}${a.count === 1 ? '' : 's'} within ${distInt} cells`,
    );
  }
  lines.push('');
}


function appendDirective(lines: string[], d: Directive): void {
  lines.push("--- Commander's Directive ---");
  if (d.setAtTick === -1) {
    lines.push('(no directive yet — using defaults; default armyTarget=idle)');
    return;
  }
  lines.push(`armyTarget: ${formatArmyTarget(d.armyTarget)}`);
  // Phase 68-B — stagingPos surfaces BEFORE defensePosture so the model sees
  // the tactical sequencing hint near armyTarget. Pixel coords; combat agent
  // is expected to attackMove the main body here first, then push to
  // armyTarget once the cluster arrives.
  if (d.stagingPos !== undefined) {
    lines.push(
      `stagingPos: { x: ${d.stagingPos.x}, y: ${d.stagingPos.y} } (army stage here before pushing — gather ~70% then push to armyTarget)`,
    );
  }
  if (d.harassTarget !== undefined) {
    lines.push(`harassTarget: ${formatHarassTarget(d.harassTarget)}`);
  }
  lines.push(`defensePosture: ${d.defensePosture}`);
  if (d.notes !== undefined && d.notes.length > 0) {
    lines.push(`notes: ${d.notes}`);
  }
  if (d.buildHub !== undefined) {
    lines.push(
      `buildHub: cellX=${d.buildHub.cellX}, cellY=${d.buildHub.cellY} (production cluster — staging area)`,
    );
  }
  lines.push(`setAtTick: ${d.setAtTick}`);
}

function formatHarassTarget(h: NonNullable<Directive['harassTarget']>): string {
  if (h.type === 'pos') {
    return `{ type: 'pos', pos: { x: ${h.pos.x}, y: ${h.pos.y} } } (detach 6-8 units to harass — engine auto-retreats them)`;
  }
  return `{ type: 'id', targetId: ${h.targetId} } (detach 6-8 units to harass that entity — engine auto-retreats them)`;
}

function formatArmyTarget(t: Directive['armyTarget']): string {
  switch (t.type) {
    case 'attack':
      return `{ type: 'attack', targetId: ${t.targetId} }`;
    case 'attackMove':
      return `{ type: 'attackMove', pos: { x: ${t.pos.x}, y: ${t.pos.y} } }`;
    case 'defend':
      return "{ type: 'defend' }";
    case 'idle':
      return "{ type: 'idle' }";
  }
}

function formatEconomySummary(view: GameView): string {
  let workers = 0;
  let ccs = 0;
  let supplyDepots = 0;
  let barracks = 0;
  let factories = 0;
  let refineries = 0;
  for (const e of view.myEntities) {
    if (e.kind === 'worker') workers++;
    else if (e.kind === 'commandCenter') ccs++;
    else if (e.kind === 'supplyDepot') supplyDepots++;
    else if (e.kind === 'barracks') barracks++;
    else if (e.kind === 'factory') factories++;
    else if (e.kind === 'refinery') refineries++;
  }
  return `Economy: ${workers} workers, ${ccs} CCs, ${supplyDepots} supply depots, ${barracks} barracks, ${factories} factories, ${refineries} refineries (production agent owns these).`;
}

function sortById(entities: readonly ViewEntity[]): ViewEntity[] {
  return [...entities].sort((a, b) => a.id - b.id);
}

function isBuildingKind(kind: string): boolean {
  return PRODUCTION_BUILDING_KINDS.has(kind) || kind === 'turret';
}

function formatEntity(e: ViewEntity, cellPx: number): string {
  const cellX = e.cellX ?? Math.floor(e.pos.x / cellPx);
  const cellY = e.cellY ?? Math.floor(e.pos.y / cellPx);
  const flags: string[] = [];
  if (e.underConstruction) flags.push('underConstruction');
  const flagStr = flags.length > 0 ? ` [${flags.join(',')}]` : '';
  const cmd = e.commandType !== undefined ? ` cmd=${e.commandType}` : '';
  return `id=${e.id} ${e.kind} at (${cellX},${cellY}) hp=${e.hp}/${e.maxHp}${cmd}${flagStr}`;
}

