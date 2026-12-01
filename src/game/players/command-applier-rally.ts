import {
  CELL,
  type BuildingKind,
  type Entity,
  type EntityId,
  type Team,
  type Vec2,
} from '../../types';
import { canBuildingProduceUnits } from '../balance';
import { inBounds, type World } from '../world';

import type { ApplyResult } from './command-applier-types';

// Multiplier on the offending enemy's attackRange used for rally-safety
// rejection. Rationale: produced units WALK to the rally on a path that may
// graze enemy fire arcs; we want a buffer so the rally itself isn't sitting
// just outside attack range while the path still crosses through it. 1.5×
// attackRange (pixels) is the smallest margin that empirically prevents the
// "rally at marine sight edge → produced units die en route" loop without
// rejecting reasonable forward rallies that are already a screen away.
const RALLY_ENEMY_RANGE_MULTIPLIER = 1.5;

const BUILDING_KINDS: ReadonlySet<string> = new Set([
  'commandCenter',
  'barracks',
  'turret',
  'refinery',
  'factory',
  'supplyDepot',
]);

function reject(reason: string): ApplyResult {
  console.warn(`[ai-command] rejected: ${reason}`);
  return { ok: false, reason };
}

function inWorldPx(p: Vec2): boolean {
  const cellX = Math.floor(p.x / CELL);
  const cellY = Math.floor(p.y / CELL);
  return inBounds(cellX, cellY);
}

function isAliveBuilding(e: Entity | undefined, team: Team): e is Entity {
  if (!e) return false;
  if (e.dead || e.hp <= 0) return false;
  if (e.team !== team) return false;
  return BUILDING_KINDS.has(e.kind);
}

export function applySetRally(
  world: World,
  team: Team,
  buildingId: EntityId,
  pos: Vec2,
): ApplyResult {
  const b = world.entities.get(buildingId);
  if (!isAliveBuilding(b, team)) return reject(`setRally building ${buildingId} invalid`);
  if (!canBuildingProduceUnits(b.kind as BuildingKind)) {
    return reject(`setRally building ${buildingId} (${b.kind}) has no rally`);
  }
  if (!inWorldPx(pos)) return reject(`setRally pos out of bounds (${pos.x},${pos.y})`);
  // Reject rallies inside enemy attack envelopes. Without this, produced units
  // walk into fire and die en route — and the LLM has no signal that the rally
  // is the cause (setRally itself always succeeds in isolation, the deaths
  // appear in the next event-tracker brief detached from the prior decision).
  // Iterate ALL enemy entities (not just unit kinds) — turrets are buildings
  // with attackRange > 0 and matter as much as marines for rally safety.
  const danger = findEnemyAttackerNear(world, team, pos);
  if (danger !== null) {
    const cellX = Math.floor(danger.enemy.pos.x / CELL);
    const cellY = Math.floor(danger.enemy.pos.y / CELL);
    return reject(
      `setRally: rally point (${pos.x}, ${pos.y}) is within attackRange of enemy ${danger.enemy.kind}#${danger.enemy.id} at (${cellX}, ${cellY}) — produced units will die en route`,
    );
  }
  b.rallyPoint = { x: pos.x, y: pos.y };
  return { ok: true };
}

interface RallyDanger {
  readonly enemy: Entity;
  readonly distSq: number;
}

// Returns the first enemy whose attack envelope contains `pos`, or null if the
// rally is safe. Uses squared distance to avoid sqrt in the hot path; the
// threshold is also squared accordingly.
function findEnemyAttackerNear(world: World, team: Team, pos: Vec2): RallyDanger | null {
  for (const e of world.entities.values()) {
    if (e.dead || e.hp <= 0) continue;
    if (e.team === team || e.team === 'neutral') continue;
    const range = e.attackRange;
    // attackRange===0 is treated identical to undefined: workers, CC, depot,
    // refinery — anything without a weapon — is not a rally hazard.
    if (range === undefined || range <= 0) continue;
    const dx = pos.x - e.pos.x;
    const dy = pos.y - e.pos.y;
    const distSq = dx * dx + dy * dy;
    const threshold = range * RALLY_ENEMY_RANGE_MULTIPLIER;
    if (distSq <= threshold * threshold) {
      return { enemy: e, distSq };
    }
  }
  return null;
}
