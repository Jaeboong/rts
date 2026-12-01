import type { World } from '../world';

// Computer-player stipend: enemy team gains a small passive MINERAL income
// each second to (a) prevent unrecoverable deadlocks where the AI loses
// every worker and can no longer afford `produce worker` (50M), and (b)
// offset the human's micromanagement advantage.
//
// Phase 68-C: passive GAS removed. The previous 2 gas/sec stipend made it
// possible for the AI to fund tank_push without ever building a refinery —
// economy/production agents would coast on free gas and `tank_push` directives
// would starve invisibly. Gas now requires the player to actually stand up
// a refinery, forcing refinery construction back into the build order.
//
// Game runs at 20Hz (TICK_DT = 1/20s), so a per-second rate translates to a
// per-tick interval. Exact integer math — avoids float drift in
// `world.resources`. Tunable here; only the enemy team receives the stipend.
//
//   5 minerals/sec @ 20 ticks/sec → +1 mineral every 4 ticks
const TICKS_PER_SEC = 20;
const MINERAL_PER_SEC = 5;

const MINERAL_INTERVAL_TICKS = TICKS_PER_SEC / MINERAL_PER_SEC;

export function passiveIncomeSystem(world: World): void {
  if (world.tickCount > 0 && world.tickCount % MINERAL_INTERVAL_TICKS === 0) {
    world.resources.enemy += 1;
  }
}
