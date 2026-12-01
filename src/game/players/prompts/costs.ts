import { BUILDING_DEFS, UNIT_PRODUCTION } from '../../balance';
import { GAS_PER_SECOND } from '../../systems/refinery';
import type { ViewEntity } from '../types';

const UNIT_ORDER = ['worker', 'marine', 'medic', 'tank-light', 'tank'] as const;
const BUILDING_ORDER = [
  'supplyDepot',
  'refinery',
  'turret',
  'barracks',
  'factory',
  'commandCenter',
] as const;

function price(minerals: number, gas: number | undefined): string {
  if (minerals === 0 && !gas) return 'free';
  return gas ? `${minerals}M+${gas}G` : `${minerals}M`;
}

export function formatCostLines(): readonly string[] {
  const units = UNIT_ORDER.flatMap((k) => {
    const def = UNIT_PRODUCTION[k];
    return def ? [`${k} ${price(def.cost, def.gasCost)} ${def.seconds}s (${def.producer})`] : [];
  });
  const buildings = BUILDING_ORDER.map((k) => {
    const def = BUILDING_DEFS[k];
    return `${k} ${price(def.cost, def.gasCost)} ${def.w}x${def.h}`;
  });
  return [`Unit costs: ${units.join(' | ')}`, `Building costs (WxH cells): ${buildings.join(' | ')}`];
}

export function unitValue(kind: string): number {
  const def = UNIT_PRODUCTION[kind as keyof typeof UNIT_PRODUCTION];
  if (!def) return 0;
  return def.cost + (def.gasCost ?? 0);
}

export function armyValue(entities: readonly ViewEntity[]): number {
  let total = 0;
  for (const e of entities) total += unitValue(e.kind);
  return total;
}

export const GAS_PER_REFINERY_PER_MIN = GAS_PER_SECOND * 60;

// Factories that `refineries` can feed when every factory builds the most
// gas-hungry unit back to back.
export function factoriesSustained(refineries: number): number {
  let worst = 0;
  for (const def of Object.values(UNIT_PRODUCTION)) {
    if (!def || def.producer !== 'factory' || !def.gasCost) continue;
    worst = Math.max(worst, def.gasCost / def.seconds);
  }
  if (worst === 0) return Number.POSITIVE_INFINITY;
  return Math.floor((refineries * GAS_PER_SECOND) / worst + 1e-9);
}

export function affordableCount(
  kind: string,
  minerals: number,
  gas: number,
): number {
  const def = UNIT_PRODUCTION[kind as keyof typeof UNIT_PRODUCTION];
  if (!def) return 0;
  const byMinerals = def.cost > 0 ? Math.floor(minerals / def.cost) : Number.POSITIVE_INFINITY;
  const byGas = def.gasCost ? Math.floor(gas / def.gasCost) : Number.POSITIVE_INFINITY;
  return Math.min(byMinerals, byGas);
}
