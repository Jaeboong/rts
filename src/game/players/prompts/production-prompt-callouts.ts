import type { ViewEntity } from '../types';

// Phase 68-D: extracted callout computations and formatters that production-
// prompt.ts surfaces above the building/resource lists. Pulled out so the
// parent prompt module stays under the 500-line ceiling once Workers/Saturation,
// Refinery-ratio, and Income lines are layered on.

// Workers per built supplyDepot — saturation ceiling. 6 = "fully saturated"
// per Phase 68-D playtest correction (was 2-3). With 5 depots, max productive
// worker count = 30. Producing the 31st worker without a 6th depot = wasted
// production: that worker has no node to claim.
export const WORKERS_PER_DEPOT = 6;

// Refineries per factory — gas-economy ratio. 1 tank costs 200 gas / 30s
// (≈ 6.7 gas/sec), 1 refinery produces 4 gas/sec, so each factory needs
// ≈ 1.7 refineries to sustain continuous tank production. Gas surpluses
// disappear as soon as factories ramp; the metric must be FACTORY:REFINERY,
// not raw gas income.
export const REFINERY_PER_FACTORY = 1.7;

interface WorkerSaturation {
  readonly workers: number;
  readonly depotsBuilt: number;
  readonly saturation: number;
}

export function computeWorkerSaturation(
  myEntities: readonly ViewEntity[],
): WorkerSaturation {
  let workers = 0;
  let depotsBuilt = 0;
  for (const e of myEntities) {
    if (e.kind === 'worker' && !e.underConstruction) workers += 1;
    else if (e.kind === 'supplyDepot' && !e.underConstruction) depotsBuilt += 1;
  }
  return {
    workers,
    depotsBuilt,
    saturation: depotsBuilt * WORKERS_PER_DEPOT,
  };
}

// Multi-state line, surfacing the key signal in three modes. The over/under
// suffix is what production agent reads to decide between produce-worker and
// build-supplyDepot — keep the wording stable so .md prompt rules can refer
// to "OVER-SATURATED" / "STOP producing workers" verbatim.
export function formatSaturationLine(s: WorkerSaturation): string {
  if (s.depotsBuilt === 0) {
    return `🚨 Workers: ${s.workers} / Saturation: 0 (no depots) — STOP producing workers, build supplyDepot first`;
  }
  const head = `🚨 Workers: ${s.workers} / Saturation: ${s.saturation} (${s.depotsBuilt} depots × ${WORKERS_PER_DEPOT})`;
  if (s.workers > s.saturation) {
    return `${head} — OVER-SATURATED, build supplyDepot before producing more workers`;
  }
  return `${head} — room for more`;
}

interface RefineryRatio {
  readonly factoriesBuilt: number;
  readonly refineriesBuilt: number;
  readonly minRefineries: number;
}

export function computeRefineryRatio(
  myEntities: readonly ViewEntity[],
): RefineryRatio {
  let factoriesBuilt = 0;
  let refineriesBuilt = 0;
  for (const e of myEntities) {
    if (e.underConstruction) continue;
    if (e.kind === 'factory') factoriesBuilt += 1;
    else if (e.kind === 'refinery') refineriesBuilt += 1;
  }
  return {
    factoriesBuilt,
    refineriesBuilt,
    minRefineries: Math.ceil(factoriesBuilt * REFINERY_PER_FACTORY),
  };
}

// Returns the formatted line, or null when the agent has 0 factories built —
// no factories means no refinery requirement, and surfacing a "0 / 0 needed"
// line just adds noise.
export function formatRefineryLine(r: RefineryRatio): string | null {
  if (r.factoriesBuilt === 0) return null;
  const head = `🚨 Refineries: ${r.refineriesBuilt} / ${r.minRefineries} needed for ${r.factoriesBuilt} factories (ratio ${REFINERY_PER_FACTORY}×)`;
  if (r.refineriesBuilt < r.minRefineries) {
    return `${head} — UNDER-PROVISIONED, build refineries`;
  }
  if (r.refineriesBuilt > r.minRefineries) {
    return `${head} — surplus, fine`;
  }
  return `${head} — provisioned`;
}
