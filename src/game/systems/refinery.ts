import type { World } from '../world';

// Phase 68-C: gas income tuned down from 5/sec → 4/sec. Tank_push at the
// previous rate funded tanks too cheaply (tank=200gas/30s ≈ 6.7gas/sec; one
// refinery covered ~75% of a single factory's appetite, two refineries
// over-supplied). 4/sec gives a sharper "you need a 2nd refinery to fully
// run a factory" signal and slows blanket tank decisions.
export const GAS_PER_SECOND = 4;

// Active refineries accumulate fractional gas; integer overflow is added to
// the owning team's gas pool each tick. Both teams produce — Phase 43 removed
// the player-only restriction so the AI must build a refinery to access gas.
export function runRefinerySystem(world: World, dt: number): void {
  for (const e of world.entities.values()) {
    if (e.kind !== 'refinery') continue;
    if (e.underConstruction) continue;
    const acc = (e.gasAccumulator ?? 0) + GAS_PER_SECOND * dt;
    const whole = Math.floor(acc);
    if (whole > 0) {
      world.gas[e.team] += whole;
      e.gasAccumulator = acc - whole;
    } else {
      e.gasAccumulator = acc;
    }
  }
}
