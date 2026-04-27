import type { World } from '../world';

import { applyAICommand } from './command-applier';
import type { AICommand, CommandResult, Player } from './types';
import { buildView } from './view';

/**
 * Drives every Player one tick: build a per-team view, call player.tick, apply
 * the returned commands, then deliver per-command outcomes back to each player
 * via `onCommandResults` (after ALL players' commands are applied — never
 * interleaved). Errors thrown inside a player are caught + logged so one rogue
 * player can't crash the loop.
 *
 * Phase 54: `tickCount` (defaults to 0 so legacy callers/tests don't break)
 * gates each player by its `viewIntervalTicks`. A player whose interval is
 * Infinity (HumanPlayer, NoOpPlayer) is skipped entirely — buildView is
 * expensive on a packed map and we don't need it for players that ignore the
 * view anyway. Tick 0 always runs every player (0 % anyN === 0) so e.g. the
 * scripted AI's first decision still fires immediately on world creation.
 */
export function runPlayers(
  world: World,
  players: readonly Player[],
  dt: number,
  tickCount = 0,
): void {
  // Bucket per player: keep insertion order matching `players` so
  // onCommandResults receives results in cmd-issue order.
  const buckets: Array<{ player: Player; results: CommandResult[] }> = [];
  for (const p of players) {
    const interval = p.viewIntervalTicks ?? 1;
    // Infinity → no buildView ever (HumanPlayer / NoOpPlayer). Other non-finite
    // values would break modulo, so reject anything that isn't a positive
    // finite int and skip the player.
    if (!Number.isFinite(interval) || interval <= 0) continue;
    if (tickCount % interval !== 0) continue;

    let cmds: readonly AICommand[];
    try {
      const view = buildView(world, p.team);
      cmds = p.tick(view, dt);
    } catch (err) {
      console.warn(`[runPlayers] ${p.team} tick threw`, err);
      buckets.push({ player: p, results: [] });
      continue;
    }
    const results: CommandResult[] = [];
    for (const cmd of cmds) {
      const outcome = applyAICommand(world, p.team, cmd);
      results.push(
        outcome.ok ? { cmd, ok: true } : { cmd, ok: false, reason: outcome.reason },
      );
    }
    buckets.push({ player: p, results });
  }
  // Deliver feedback after all applies — players observing the world from
  // onCommandResults see a consistent post-cycle state.
  for (const { player, results } of buckets) {
    if (!player.onCommandResults) continue;
    try {
      player.onCommandResults(results);
    } catch (err) {
      console.warn(`[runPlayers] ${player.team} onCommandResults threw`, err);
    }
  }
}
