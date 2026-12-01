import type { Entity } from '../types';
import { recordSnapshot as recordIncomeSnapshot } from './income-tracker';
import { TICK_DT, type Game } from './loop';
import { findPathStats } from './pathfinding';
import { alertResponseSystem } from './systems/alert-response';
import { autoRetreatSystem } from './systems/auto-retreat';
import { runCollisionSystem } from './systems/collision';
import { combatSystem, hasHostileInAttackRange } from './systems/combat';
import { constructionSystem } from './systems/construction';
import { gatherSystem } from './systems/gather';
import { runHealingSystem } from './systems/healing';
import { idleAutoGatherSystem } from './systems/idle-auto-gather';
import { movementSystem, requestPathToPoint, shouldRepath } from './systems/movement';
import { passiveIncomeSystem } from './systems/passive-income';
import { productionSystem } from './systems/production';
import { runRefinerySystem } from './systems/refinery';
import { tacticalSystem } from './systems/tactical';
import { removeEntity, setOccupancy, type World } from './world';

const SYSTEM_NAMES = [
  'tactical',
  'autoRetreat',
  'driveCommands',
  'movement',
  'idleAutoGather',
  'gather',
  'collision',
  'construction',
  'refinery',
  'passiveIncome',
  'production',
  'combat',
  'alertResponse',
  'healing',
  'cleanupDead',
] as const;
type SystemName = (typeof SYSTEM_NAMES)[number];

type PerfBucket = { sum: number; max: number; count: number };
type PerfState = {
  tick: number;
  windowStartTick: number;
  windowTotalMs: number;
  totalMax: number;
  totalCount: number;
  systems: Record<SystemName, PerfBucket>;
  lastTick: Record<SystemName, number>;
  lastTotalMs: number;
};

const REPORT_INTERVAL = 60;
const SPIKE_THRESHOLD_MS = 50;
// Per-tick A* visit budget for driveCommands. An open-ground path now costs
// roughly one pop per path cell (a few hundred), a detour around a base a few
// thousand; 8k dispatches a 200-unit order within ~7 ticks while bounding a
// tick's A* to one worst-case search past the budget. Excess requests defer
// to the next tick.
const DRIVE_COMMANDS_VISIT_BUDGET = 8000;

function makeBucket(): PerfBucket {
  return { sum: 0, max: 0, count: 0 };
}

function makeSystemMap<T>(init: () => T): Record<SystemName, T> {
  const out = {} as Record<SystemName, T>;
  for (const name of SYSTEM_NAMES) out[name] = init();
  return out;
}

let perf: PerfState = {
  tick: 0,
  windowStartTick: 0,
  windowTotalMs: 0,
  totalMax: 0,
  totalCount: 0,
  systems: makeSystemMap(makeBucket),
  lastTick: makeSystemMap(() => 0),
  lastTotalMs: 0,
};

type DcStats = {
  pathReq: number;
  inRangeBreaks: number;
  visitedSum: number;
  visitedMax: number;
  hhirCalls: number;
  hhirMs: number;
  iterCount: number;
  unitCmdCount: number;
};
let dcStats: DcStats = {
  pathReq: 0,
  inRangeBreaks: 0,
  visitedSum: 0,
  visitedMax: 0,
  hhirCalls: 0,
  hhirMs: 0,
  iterCount: 0,
  unitCmdCount: 0,
};

export function resetSimPerf(): void {
  perf = {
    tick: 0,
    windowStartTick: 0,
    windowTotalMs: 0,
    totalMax: 0,
    totalCount: 0,
    systems: makeSystemMap(makeBucket),
    lastTick: makeSystemMap(() => 0),
    lastTotalMs: 0,
  };
}

function timed<T>(name: SystemName, fn: () => T): T {
  const start = performance.now();
  const out = fn();
  const elapsed = performance.now() - start;
  const bucket = perf.systems[name];
  bucket.sum += elapsed;
  if (elapsed > bucket.max) bucket.max = elapsed;
  bucket.count += 1;
  perf.lastTick[name] = elapsed;
  return out;
}

function fmt(n: number): string {
  return (Math.round(n * 10) / 10).toFixed(1);
}

function emitSpike(totalMs: number): void {
  const parts: string[] = [];
  const entries = SYSTEM_NAMES.map((name) => [name, perf.lastTick[name]] as const)
    .filter(([, v]) => v > 1)
    .sort((a, b) => b[1] - a[1]);
  for (const [name, v] of entries) parts.push(`${name}=${fmt(v)}`);
  console.warn(`[perf SPIKE @ tick ${perf.tick} total=${fmt(totalMs)}ms] ${parts.join(' ')}`);
  const dcMs = perf.lastTick.driveCommands;
  if (dcMs > 0 && dcMs / totalMs > 0.5) {
    const avgVisited = dcStats.pathReq > 0 ? Math.round(dcStats.visitedSum / dcStats.pathReq) : 0;
    const hhirAvgMs = dcStats.hhirCalls > 0 ? dcStats.hhirMs / dcStats.hhirCalls : 0;
    console.warn(
      `[dc detail @ tick ${perf.tick}] iter=${dcStats.iterCount} unitCmd=${dcStats.unitCmdCount} hhirCalls=${dcStats.hhirCalls} hhirMs=${fmt(dcStats.hhirMs)} hhirAvgUs=${fmt(hhirAvgMs * 1000)} pathReq=${dcStats.pathReq} inRangeBreaks=${dcStats.inRangeBreaks} avgVisited=${avgVisited} maxVisited=${dcStats.visitedMax}`,
    );
  }
}

function emitRolling(): void {
  const totalMs = perf.windowTotalMs;
  const startTick = perf.windowStartTick;
  const endTick = perf.tick;
  const avg = perf.totalCount > 0 ? totalMs / perf.totalCount : 0;
  const rows = SYSTEM_NAMES.map((name) => {
    const b = perf.systems[name];
    const totalSys = b.sum;
    const avgSys = b.count > 0 ? totalSys / b.count : 0;
    const pct = totalMs > 0 ? (totalSys / totalMs) * 100 : 0;
    return {
      system: name,
      avgMs: Number(fmt(avgSys)),
      maxMs: Number(fmt(b.max)),
      totalMs: Number(fmt(totalSys)),
      pctOfTotal: Number(fmt(pct)),
    };
  }).sort((a, b) => b.totalMs - a.totalMs);
  console.log(
    `[perf rolling tick ${startTick}-${endTick} total=${fmt(totalMs)}ms@${fmt(avg)}ms-avg max=${fmt(perf.totalMax)}ms]`,
  );
  console.table(rows);
  perf.windowStartTick = endTick;
  perf.windowTotalMs = 0;
  perf.totalMax = 0;
  perf.totalCount = 0;
  for (const name of SYSTEM_NAMES) perf.systems[name] = makeBucket();
}

export function runTick(game: Game): void {
  const dt = TICK_DT;
  perf.tick += 1;
  const tickStart = performance.now();
  // Phase 49: scripted tactical/micro runs FIRST so retreat/chase decisions
  // can issue commands before driveCommands consumes them this tick. Order:
  //   tacticalSystem  → may set/clear command (retreat to CC, return to origin)
  //   driveCommands   → fresh command gets its path requested same tick
  //   movementSystem  → walks the path
  //   combatSystem    → fires (auto-acquire respects new attackTargetId rules)
  timed('tactical', () => tacticalSystem(game.world));
  // Phase 68-B: auto-retreat runs RIGHT AFTER tactical so a low-HP harasser
  // gets its retreat command set before driveCommands requests this tick's
  // A*. Same set-then-walk pattern as tactical → driveCommands.
  timed('autoRetreat', () => autoRetreatSystem(game.world));
  timed('driveCommands', () => driveCommands(game.world));
  timed('movement', () => movementSystem(game.world, dt));
  // Auto-issues a gather command to long-idle workers BEFORE gatherSystem so
  // the freshly-set command is consumed in the same tick (init branch starts
  // the toNode walk immediately).
  timed('idleAutoGather', () => idleAutoGatherSystem(game.world));
  timed('gather', () => gatherSystem(game.world, dt));
  timed('collision', () => runCollisionSystem(game.world));
  timed('construction', () => constructionSystem(game.world, dt));
  // Refinery runs after construction so a just-completed refinery starts producing the same tick.
  timed('refinery', () => runRefinerySystem(game.world, dt));
  // Computer-player stipend: enemy team gets a small passive income each tick.
  // See passive-income.ts for rationale (deadlock recovery + AI economy aid).
  timed('passiveIncome', () => passiveIncomeSystem(game.world));
  timed('production', () => productionSystem(game.world, dt));
  timed('combat', () => combatSystem(game.world, dt));
  // Phase 65: code-level reactive defense. Runs AFTER combat (so this tick's
  // hp deltas are visible) and BEFORE healing (so healing-recovered units
  // don't trigger a false alarm via prior-tick stale snapshots). Sets
  // attackMove commands on idle responders; driveCommands on the next tick
  // requests A* and movement walks the path normally.
  timed('alertResponse', () => alertResponseSystem(game.world, dt));
  // Heal AFTER alert-response so a marine that took damage this tick still gets a same-tick "second wind".
  timed('healing', () => runHealingSystem(game.world, dt));
  timed('cleanupDead', () => cleanupDead(game.world));
  // Phase 68-C: sample resource totals AFTER all systems have run for this
  // tick — gather/refinery deposits, production spend, passive stipend, dead
  // entity refunds are all already settled. Cheap O(team count × resource
  // count) writes; not worth a 'timed' bucket of its own.
  recordIncomeSnapshot(game.world, game.world.incomeTracker);
  const totalMs = performance.now() - tickStart;
  perf.lastTotalMs = totalMs;
  perf.windowTotalMs += totalMs;
  perf.totalCount += 1;
  if (totalMs > perf.totalMax) perf.totalMax = totalMs;
  if (totalMs > SPIKE_THRESHOLD_MS) emitSpike(totalMs);
  if (perf.tick - perf.windowStartTick >= REPORT_INTERVAL) emitRolling();
}

function driveCommands(world: World): void {
  dcStats.pathReq = 0;
  dcStats.inRangeBreaks = 0;
  dcStats.visitedSum = 0;
  dcStats.visitedMax = 0;
  dcStats.hhirCalls = 0;
  dcStats.hhirMs = 0;
  dcStats.iterCount = 0;
  dcStats.unitCmdCount = 0;
  for (const e of world.entities.values()) {
    dcStats.iterCount += 1;
    if (!isUnit(e) || !e.command) continue;
    dcStats.unitCmdCount += 1;
    const cmd = e.command;
    switch (cmd.type) {
      case 'move':
      case 'attackMove': {
        // attackMove engaged: hostile in fire range → break out so this loop
        // doesn't request a fresh attackMove path. combatSystem (later this
        // tick) sets combatHold which gates movement next tick.
        if (cmd.type === 'attackMove') {
          const hhirStart = performance.now();
          const hostileInRange = hasHostileInAttackRange(world, e);
          dcStats.hhirMs += performance.now() - hhirStart;
          dcStats.hhirCalls += 1;
          if (hostileInRange) {
            // combatSystem (later this tick) will set combatHold for the in-range
            // target; movement reads it next tick. Don't null path here — that was
            // the source of stutter (path → null → 0.5s shouldRepath gate → rebuild).
            dcStats.inRangeBreaks += 1;
            break;
          }
          // Phase 56-C: engaged with a chase target — combat (later this tick)
          // manages the chase path. Don't re-request toward cmd.target here:
          // overriding the chase intent each tick produced the "stutter" between
          // cmd.target's route and the chase target.
          if (e.attackTargetId !== null && e.attackTargetId !== undefined) {
            break;
          }
          // A medic on attackMove that stopped to heal: healing owns its path
          // until the patient is topped up, same as the chase case above.
          if (e.healSubState === 'healing') break;
        }
        if (e.path === null || e.path === undefined) {
          if (dcStats.visitedSum >= DRIVE_COMMANDS_VISIT_BUDGET) break;
          if (!shouldRepath(e.id)) break;
          const ok = requestPathToPoint(world, e, cmd.target);
          dcStats.pathReq += 1;
          dcStats.visitedSum += findPathStats.lastVisited;
          if (findPathStats.lastVisited > dcStats.visitedMax) {
            dcStats.visitedMax = findPathStats.lastVisited;
          }
          if (!ok) {
            e.command = null;
            continue;
          }
        }
        if (e.path && e.path.length === 0) {
          e.command = null;
          e.path = null;
        }
        break;
      }
      case 'attack':
      case 'gather':
      case 'build':
        // handled by their respective systems
        break;
    }
  }
}

function cleanupDead(world: World): void {
  // Phase 54: drain the deathQueue. Entities are marked dead via markDead()
  // (combat kill, mineral-node depletion, etc.) which pushes the id here, so
  // we no longer need a per-tick full entities scan. Order is irrelevant —
  // releaseStampedResource + reapplyResourceOccupancy don't observe siblings.
  while (world.deathQueue.length > 0) {
    const id = world.deathQueue.pop();
    if (id === undefined) break;
    const e = world.entities.get(id);
    if (!e) continue;
    releaseStampedResource(world, e);
    removeEntity(world, id);
    reapplyResourceOccupancy(world, e);
  }
}

// supplyDepot/refinery sit on top of mineralNode/gasGeyser sharing the same 5×5
// footprint. Before removing the dead building, null the back-pointer on the
// surviving resource so the renderer redraws it and gather treats it as raw again.
function releaseStampedResource(world: World, dead: Entity): void {
  if (dead.kind === 'supplyDepot' && dead.mineralNodeId !== null && dead.mineralNodeId !== undefined) {
    const node = world.entities.get(dead.mineralNodeId);
    if (node && !node.dead && node.kind === 'mineralNode') {
      node.depotId = null;
    }
  } else if (dead.kind === 'refinery' && dead.geyserId !== null && dead.geyserId !== undefined) {
    const geyser = world.entities.get(dead.geyserId);
    if (geyser && !geyser.dead && geyser.kind === 'gasGeyser') {
      geyser.refineryId = null;
    }
  }
}

// removeEntity zeros occupancy across the dead 5×5 footprint, which clobbers the
// surviving mineralNode/gasGeyser cells. Re-stamp them so pathfinding still
// treats the resource as a static obstacle.
function reapplyResourceOccupancy(world: World, dead: Entity): void {
  if (dead.kind === 'supplyDepot' && dead.mineralNodeId !== null && dead.mineralNodeId !== undefined) {
    const node = world.entities.get(dead.mineralNodeId);
    if (
      node &&
      !node.dead &&
      node.kind === 'mineralNode' &&
      node.cellX !== undefined &&
      node.cellY !== undefined &&
      node.sizeW &&
      node.sizeH
    ) {
      setOccupancy(world, node.cellX, node.cellY, node.sizeW, node.sizeH, node.id);
    }
  } else if (dead.kind === 'refinery' && dead.geyserId !== null && dead.geyserId !== undefined) {
    const geyser = world.entities.get(dead.geyserId);
    if (
      geyser &&
      !geyser.dead &&
      geyser.kind === 'gasGeyser' &&
      geyser.cellX !== undefined &&
      geyser.cellY !== undefined &&
      geyser.sizeW &&
      geyser.sizeH
    ) {
      setOccupancy(world, geyser.cellX, geyser.cellY, geyser.sizeW, geyser.sizeH, geyser.id);
    }
  }
}

function isUnit(e: Entity): boolean {
  return (
    e.kind === 'worker' ||
    e.kind === 'marine' ||
    e.kind === 'tank' ||
    e.kind === 'tank-light' ||
    e.kind === 'medic' ||
    e.kind === 'enemyDummy'
  );
}
