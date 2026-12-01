import { CELL, type Entity, type EntityId } from '../../types';
import { requestPathAdjacent } from './movement';
import { ensureSpatialGrid, queryRadius } from './spatial-grid';
import type { World } from '../world';

// Phase 65 — code-level reactive defense. Runs every tick (50ms) AFTER combat
// has applied this tick's damage, BEFORE healing/cleanupDead. The Combat LLM
// agent has 15-20s latency, so this fills the reactivity gap by commandeering
// idle own-team military toward attackers in milliseconds.
//
// Invariants:
//   1. LLM commands ALWAYS win. We only commandeer units whose
//      command/path/attackTargetId are all empty (truly idle).
//   2. The next-tick LLM command pipeline supersedes our auto-attackMove via
//      the existing command-applier path (we set `command`, not `path` —
//      driveCommands handles A* on the next tick).
//   3. Per-victim cooldown (20 ticks = 1s) prevents alert spam on continuous
//      damage; one alarm per victim per second is plenty for reactivity.

// Radius constants — tuned for "close enough to help fast". Military radius is
// modeled on marine attackRange (10 cells) + a few cells of approach buffer so
// idle units stationed near a barracks rally can respond to a CC poke without
// crossing the whole base. Worker radius is tighter (workers don't fight; we
// only need them to flee toward home).
//
// CELL = 16 px:
//   12 cells = 192 px — matches one barracks footprint diagonal + a touch.
//   8 cells  = 128 px — one CC footprint diameter; "near my own building".
export const ALERT_RADIUS_MILITARY_CELLS = 12;
export const ALERT_RADIUS_WORKER_CELLS = 8;

// Tick cooldown per victim. 20 ticks @ 20Hz = 1.0s. A continuous attack
// stream produces a steady 6 dmg per second from a single marine; firing the
// alarm every shot would spam. 1 second is enough granularity to re-aim
// responders if the original attacker dies and a fresh one moves in.
export const ALERT_COOLDOWN_TICKS = 20;

// Cap responders per alert. 6 marines is enough to push back a single attacker
// or scouting force without commandeering the entire idle army (which would
// make the LLM's army management feel jerky). Bigger threats produce repeated
// alerts on subsequent damaged entities and accumulate responders naturally.
export const MAX_RESPONDERS_PER_ALERT = 6;

// Damage detection: WeakMap<Entity, number> of last-seen HP per entity. First
// call after construction = baseline (no alerts emitted), subsequent calls
// detect deltas. Combat.ts has no event/queue surface so HP-diff is the
// cleanest non-invasive signal; pairing it with `target.lastDamageBy` (set by
// combat BEFORE the hp deduction) names the attacker for free.
const hpSnapshot = new WeakMap<Entity, number>();

// Per-victim cooldown: victimId → tick-of-last-alert. We don't need to clear
// stale entries; a dead victim's id never recurs and the map size is bounded
// by total entities ever damaged. Persists across ticks.
const lastAlertTick = new Map<EntityId, number>();

// Reusable scratch for spatial-grid queries — one per call site to keep
// concurrent reads independent on the same tick.
const responderCandidates: EntityId[] = [];

const MILITARY_KINDS: ReadonlySet<string> = new Set([
  'marine',
  'tank',
  'tank-light',
  'medic',
]);

const BUILDING_KINDS: ReadonlySet<string> = new Set([
  'commandCenter',
  'barracks',
  'turret',
  'refinery',
  'factory',
  'supplyDepot',
]);

export function alertResponseSystem(world: World, _dt: number): void {
  ensureSpatialGrid(world);

  // PASS 1: detect damaged own-team entities by diffing snapshot vs current HP.
  // Collect victims into a local array so PASS 2 can iterate with a
  // commandeered-this-tick set (prevents one marine from being assigned to two
  // different alarms in the same tick).
  const victims: Entity[] = [];
  for (const e of world.entities.values()) {
    if (e.dead) continue;
    if (!isOwnDefendable(e)) continue;
    const prev = hpSnapshot.get(e);
    hpSnapshot.set(e, e.hp);
    if (prev === undefined) continue; // baseline tick — no diff
    if (e.hp >= prev) continue; // no damage (heal/no-change)
    victims.push(e);
  }
  if (victims.length === 0) return;

  // PASS 2: triage each victim. Cooldown gate first (cheapest), then attacker
  // identification, then responder assignment.
  const commandeeredThisTick = new Set<EntityId>();
  for (const victim of victims) {
    const last = lastAlertTick.get(victim.id);
    if (last !== undefined && world.tickCount - last < ALERT_COOLDOWN_TICKS) {
      continue;
    }
    lastAlertTick.set(victim.id, world.tickCount);

    if (victim.kind === 'worker') {
      handleWorkerVictim(world, victim);
      continue;
    }
    handleMilitaryOrBuildingVictim(world, victim, commandeeredThisTick);
  }
}

// Worker damaged → flee=true + path to nearest CC adjacency. If no CC exists,
// leave the worker alone (no safe haven; it dies in place, which is the same
// fate the player faces in retreat-with-no-CC).
function handleWorkerVictim(world: World, worker: Entity): void {
  const cc = findNearestOwnCC(world, worker);
  if (!cc) return;
  worker.flee = true;
  // Cancel any active worker command so the flee path has a clear lane. The
  // gather state machine re-acquires after flee (when path empties → flee
  // clears in movement PASS C, idleAutoGather re-issues gather).
  worker.command = null;
  // requestPathAdjacent writes to worker.path on success; on failure the
  // worker stays put with flee=true, which clears next tick when path is
  // still null (movement.ts PASS C).
  requestPathAdjacent(world, worker, cc);
}

// Building/military damaged → commandeer up to MAX_RESPONDERS_PER_ALERT idle
// own-team military within ALERT_RADIUS_MILITARY_CELLS. Issue attackMove to
// the attacker's position (or the victim's position if attacker unknown);
// driveCommands picks up the new command on the next tick and requests A*.
function handleMilitaryOrBuildingVictim(
  world: World,
  victim: Entity,
  commandeeredThisTick: Set<EntityId>,
): void {
  const attackerPos = identifyAttackerPos(world, victim);
  if (!attackerPos) return; // no signal → can't direct help

  const responders = findIdleMilitaryResponders(world, victim, commandeeredThisTick);
  if (responders.length === 0) return;

  responders.sort((a, b) => distSq(a, victim) - distSq(b, victim));
  const cap = Math.min(MAX_RESPONDERS_PER_ALERT, responders.length);
  for (let i = 0; i < cap; i++) {
    const responder = responders[i];
    responder.command = {
      type: 'attackMove',
      target: { x: attackerPos.x, y: attackerPos.y },
    };
    commandeeredThisTick.add(responder.id);
  }
}

// Resolve attacker position from the attribution chain. Priority:
//   1. victim.lastDamageBy → entity.pos (directly named by combat.ts)
//   2. nearest enemy military within ALERT_RADIUS_MILITARY_CELLS
//   3. null — no usable signal
function identifyAttackerPos(
  world: World,
  victim: Entity,
): { x: number; y: number } | null {
  if (victim.lastDamageBy !== undefined) {
    const attacker = world.entities.get(victim.lastDamageBy);
    if (attacker && !attacker.dead && attacker.team !== victim.team) {
      return { x: attacker.pos.x, y: attacker.pos.y };
    }
  }
  // Fallback: scan spatial grid for nearest hostile military.
  const radiusPx = ALERT_RADIUS_MILITARY_CELLS * CELL;
  const cx = victim.cellX !== undefined && victim.cellY !== undefined && victim.sizeW !== undefined && victim.sizeH !== undefined
    ? (victim.cellX + victim.sizeW / 2) * CELL
    : victim.pos.x;
  const cy = victim.cellX !== undefined && victim.cellY !== undefined && victim.sizeW !== undefined && victim.sizeH !== undefined
    ? (victim.cellY + victim.sizeH / 2) * CELL
    : victim.pos.y;
  responderCandidates.length = 0;
  queryRadius(world.spatialGrid, cx, cy, radiusPx, responderCandidates);
  let bestId: EntityId | null = null;
  let bestSq = Infinity;
  const seen = new Set<EntityId>();
  for (const id of responderCandidates) {
    if (id === victim.id) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    const e = world.entities.get(id);
    if (!e || e.dead) continue;
    if (e.team === victim.team || e.team === 'neutral') continue;
    if (!MILITARY_KINDS.has(e.kind) && e.kind !== 'enemyDummy') continue;
    const dx = e.pos.x - cx;
    const dy = e.pos.y - cy;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestSq) {
      bestId = e.id;
      bestSq = d2;
    }
  }
  if (bestId === null) return null;
  const attacker = world.entities.get(bestId);
  if (!attacker) return null;
  return { x: attacker.pos.x, y: attacker.pos.y };
}

// Find idle own-team military within ALERT_RADIUS_MILITARY_CELLS of the
// victim's position. "Idle" = command/path/attackTargetId all empty. Excludes
// any unit already commandeered by an earlier victim this tick.
function findIdleMilitaryResponders(
  world: World,
  victim: Entity,
  commandeeredThisTick: Set<EntityId>,
): Entity[] {
  const radiusPx = ALERT_RADIUS_MILITARY_CELLS * CELL;
  const cx = victim.cellX !== undefined && victim.cellY !== undefined && victim.sizeW !== undefined && victim.sizeH !== undefined
    ? (victim.cellX + victim.sizeW / 2) * CELL
    : victim.pos.x;
  const cy = victim.cellX !== undefined && victim.cellY !== undefined && victim.sizeW !== undefined && victim.sizeH !== undefined
    ? (victim.cellY + victim.sizeH / 2) * CELL
    : victim.pos.y;
  responderCandidates.length = 0;
  queryRadius(world.spatialGrid, cx, cy, radiusPx, responderCandidates);
  const out: Entity[] = [];
  const seen = new Set<EntityId>();
  for (const id of responderCandidates) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (commandeeredThisTick.has(id)) continue;
    const e = world.entities.get(id);
    if (!e || e.dead) continue;
    if (e.team !== victim.team) continue;
    if (!MILITARY_KINDS.has(e.kind)) continue;
    if (!isIdle(e)) continue;
    if (e.underConstruction) continue;
    out.push(e);
  }
  return out;
}

// "Idle" per Phase 65 spec: no command, no active path, no current attack
// target. Static units (turret with speed=0) are also excluded — they can't
// reposition anyway, and combatSystem already reaches anything in their range.
function isIdle(e: Entity): boolean {
  if (e.command) return false;
  if (e.path && e.path.length > 0) return false;
  if (e.attackTargetId !== null && e.attackTargetId !== undefined) return false;
  if (!e.speed || e.speed <= 0) return false;
  return true;
}

function isOwnDefendable(e: Entity): boolean {
  if (e.team === 'neutral') return false;
  if (e.kind === 'worker') return true;
  if (MILITARY_KINDS.has(e.kind)) return true;
  if (BUILDING_KINDS.has(e.kind)) return true;
  return false;
}

// Mirrors tactical.ts's findNearestOwnCC — duplicated by intent so this system
// has no dependency on tactical.ts (alert-response is callable in isolation).
function findNearestOwnCC(world: World, unit: Entity): Entity | null {
  let best: Entity | null = null;
  let bestSq = Infinity;
  for (const cc of world.entities.values()) {
    if (cc.kind !== 'commandCenter') continue;
    if (cc.team !== unit.team) continue;
    if (cc.dead) continue;
    if (cc.underConstruction) continue;
    const dx = cc.pos.x - unit.pos.x;
    const dy = cc.pos.y - unit.pos.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestSq) {
      best = cc;
      bestSq = d2;
    }
  }
  return best;
}

function distSq(a: Entity, b: Entity): number {
  const ax = a.cellX !== undefined && a.cellY !== undefined && a.sizeW !== undefined && a.sizeH !== undefined
    ? (a.cellX + a.sizeW / 2) * CELL
    : a.pos.x;
  const ay = a.cellX !== undefined && a.cellY !== undefined && a.sizeW !== undefined && a.sizeH !== undefined
    ? (a.cellY + a.sizeH / 2) * CELL
    : a.pos.y;
  const bx = b.cellX !== undefined && b.cellY !== undefined && b.sizeW !== undefined && b.sizeH !== undefined
    ? (b.cellX + b.sizeW / 2) * CELL
    : b.pos.x;
  const by = b.cellX !== undefined && b.cellY !== undefined && b.sizeW !== undefined && b.sizeH !== undefined
    ? (b.cellY + b.sizeH / 2) * CELL
    : b.pos.y;
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

// Test hook: clear shared cooldown / snapshot state between scenarios.
export function resetAlertResponseState(): void {
  lastAlertTick.clear();
  // hpSnapshot is a WeakMap and clears via GC of dropped entities — but for
  // tests that reuse the same Entity object across scenarios we need a hard
  // reset. WeakMap has no .clear(); rebind to a fresh one via the Map proto
  // trick isn't safe for `const`. Tests instead spawn fresh entities; this
  // only resets the per-victim cooldown.
}
