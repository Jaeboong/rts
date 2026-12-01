import type { EntityId, Team } from '../../types';
import type { World } from '../world';

// Phase 68-C: military entity kinds. Used by command-applier to reject
// `move` / `attack` commands that target ANY military unit — the LLM combat
// agent must use `attackMove` for all military repositioning AND focus
// engagements (the engine's auto-acquire makes explicit `attack` redundant
// and bare `move` causes military to suicide-rush a single point ignoring
// hostiles en route).
//
// `enemyDummy` is intentionally NOT in the set — it's used as a
// stationary target for the player and never receives commands; the
// reject should not fire for incidental enemyDummy ids in unitIds.
const MILITARY_KINDS: ReadonlySet<string> = new Set([
  'marine',
  'tank',
  'tank-light',
  'medic',
]);

/**
 * Returns true if any id in `unitIds` resolves to a live, owned-by-`team`
 * military entity. Stale ids, dead entities, wrong-team ids, and non-military
 * (workers) are ignored. The rejection only fires when at least ONE valid
 * military unit appears — a pure-worker move() still works as before.
 */
export function unitIdsContainOwnMilitary(
  world: World,
  team: Team,
  unitIds: readonly EntityId[],
): boolean {
  for (const id of unitIds) {
    const e = world.entities.get(id);
    if (!e) continue;
    if (e.dead || e.hp <= 0) continue;
    if (e.team !== team) continue;
    if (MILITARY_KINDS.has(e.kind)) return true;
  }
  return false;
}
