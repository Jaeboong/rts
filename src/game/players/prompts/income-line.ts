import type { GameView, ViewEntity } from '../types';

// Phase 68-D: shared income-line formatter, lifted out of commander-prompt.ts
// so production-prompt can show the same line. The gas-starvation suffix is
// kept identical across both prompts — both agents need to react to the
// same signal, and divergence here would let one agent silently disagree
// about whether a refinery push is urgent.
//
// Threshold logic (matches Phase 68-C commander rule):
//   - gas income < 30/min AND own factories ≥ 1 → CRITICAL ("refinery URGENT")
//   - gas income < 30/min only → soft warning ("build refinery!")
//   - gas income ≥ 30/min → no suffix (ramping or healthy supply)
// Numbers rounded to integers — fractional per-min noise hides the signal.
export function formatIncomeLine(view: GameView): string {
  const income = view.income ?? { minerals: 0, gas: 0 };
  const minerals = Math.round(income.minerals);
  const gas = Math.round(income.gas);
  let suffix = '';
  if (gas < 30) {
    const factoryCount = countOwnFactories(view.myEntities);
    if (factoryCount >= 1) {
      suffix = `   ⚠️ CRITICAL: gas=${gas} starves ${factoryCount} factories — refinery URGENT`;
    } else {
      suffix = `   ⚠️ gas is ${gas} — build refinery!`;
    }
  }
  return `Income (last 10s, /min): minerals=${minerals}, gas=${gas}${suffix}`;
}

function countOwnFactories(entities: readonly ViewEntity[]): number {
  let n = 0;
  for (const e of entities) {
    if (e.kind === 'factory' && !e.underConstruction) n += 1;
  }
  return n;
}
