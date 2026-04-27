import type { Entity } from '../types';

/**
 * Phase 58 convoy speed: minimum positive `speed` across the given units, or
 * `undefined` when none has a positive speed. Used by issueRightClick /
 * issueAttackModeClick to stamp `groupSpeed` on every formation member so a
 * mixed group (e.g. tank+marine) moves cohesively at the slowest pace.
 */
export function minSpeed(units: readonly Entity[]): number | undefined {
  let m: number | undefined;
  for (const u of units) {
    if (u.speed === undefined || u.speed <= 0) continue;
    if (m === undefined || u.speed < m) m = u.speed;
  }
  return m;
}
