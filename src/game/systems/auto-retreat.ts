import type { Entity } from '../../types';
import type { World } from '../world';

/**
 * Phase 68-B — auto-retreat system. For each entity equipped with both
 * `autoRetreatHpPct` and `retreatPos`, monitor hp/hpMax and issue a move
 * command toward retreatPos when the unit falls below the threshold.
 *
 * Wiring contract:
 *  - Combat agent (or scripted harass dispatch) stamps autoRetreatHpPct +
 *    retreatPos onto a unit when sending it on a harass run.
 *  - Engine ticks this system between `tactical` and `driveCommands` so the
 *    fresh move command reaches A* request in the same tick (mirrors
 *    tactical's set-then-walk timing).
 *  - Idempotent: once the retreat move is set, `autoRetreatTriggered=true`
 *    blocks re-issuing every tick. The flag clears if hp recovers above the
 *    threshold (rare but possible when a medic catches up), letting the unit
 *    be re-detached later.
 *
 * Why a system rather than baked into combat: combat.ts is busy enough; a
 * dedicated 50-line system is easier to test and reason about, and it
 * preserves the LLM-emitted command pipeline (the auto-retreat move flows
 * through driveCommands → movementSystem like any other).
 */
export function autoRetreatSystem(world: World): void {
  for (const e of world.entities.values()) {
    if (e.dead) continue;
    if (e.autoRetreatHpPct === undefined) continue;
    if (e.retreatPos === undefined) continue;
    if (!Number.isFinite(e.hp) || !Number.isFinite(e.hpMax) || e.hpMax <= 0) {
      continue;
    }

    const ratio = e.hp / e.hpMax;
    if (ratio >= e.autoRetreatHpPct) {
      // Unit healed back above threshold — clear the trigger so we'll
      // re-arm next time hp drops. Don't touch its current command (the
      // unit may be doing something else now; we already retreated once).
      if (e.autoRetreatTriggered === true) {
        e.autoRetreatTriggered = false;
      }
      continue;
    }

    // Below threshold. Single-shot: only issue once per drop. The flag
    // resets when hp recovers (above branch), so a unit that retreats,
    // gets healed, then takes damage again can be re-issued.
    if (e.autoRetreatTriggered === true) continue;

    // Double-check: if the unit ALREADY has a move command pointing at the
    // retreat pos (within 2 cells of slack), treat the retreat as "in
    // progress" and just mark the flag. This handles the case where two
    // separate code paths set the same retreat (alert-response + auto-
    // retreat) without issuing duplicate A* requests.
    if (alreadyRetreating(e)) {
      e.autoRetreatTriggered = true;
      continue;
    }

    // Issue the move. Setting `command` is enough — driveCommands picks it
    // up later in this tick and requests A*; movement walks the path.
    e.command = { type: 'move', target: { x: e.retreatPos.x, y: e.retreatPos.y } };
    e.path = null;
    e.attackTargetId = null;
    e.combatHold = false;
    e.autoRetreatTriggered = true;
  }
}

// Within ~2 cells (32 px) of the retreat target on the existing move command
// counts as "already retreating". Stops the auto-retreat system from
// clobbering an in-flight retreat path.
const ALREADY_RETREATING_PX = 32;

function alreadyRetreating(e: Entity): boolean {
  const cmd = e.command;
  if (!cmd || cmd.type !== 'move') return false;
  if (e.retreatPos === undefined) return false;
  const dx = cmd.target.x - e.retreatPos.x;
  const dy = cmd.target.y - e.retreatPos.y;
  return dx * dx + dy * dy <= ALREADY_RETREATING_PX * ALREADY_RETREATING_PX;
}
