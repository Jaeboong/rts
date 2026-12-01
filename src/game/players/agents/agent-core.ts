import { groupBases, hostilesNear } from '../prompts/bases';
import { directiveCore } from '../prompts/common';
import { armyValue } from '../prompts/costs';
import { BUILDING_KINDS, MILITARY_KINDS, PRODUCER_KINDS } from '../prompts/geometry';
import type { Squad } from '../prompts/squads';
import type { CommandResult, GameView, LLMExchange } from '../types';

import type { Directive } from './types';

const EXCHANGE_CAP = 10;

export type MutableExchange = { -readonly [K in keyof LLMExchange]: LLMExchange[K] };

export class ExchangeLog {
  private items: LLMExchange[] = [];

  open(tick: number, nowMs: number, prompt: string): MutableExchange {
    const exchange: MutableExchange = {
      tickAtRequest: tick,
      requestedAtMs: nowMs,
      respondedAtMs: null,
      prompt,
      rawResponse: null,
      parsedCount: 0,
      status: 'pending',
    };
    this.items = [exchange, ...this.items].slice(0, EXCHANGE_CAP);
    return exchange;
  }

  recent(): readonly LLMExchange[] {
    return this.items;
  }
}

// Collapses applier rejections into one line per distinct reason so a batch
// of twenty identical failures costs one line of the next prompt.
export function summarizeRejections(results: readonly CommandResult[]): readonly string[] {
  const counts = new Map<string, number>();
  for (const r of results) {
    if (r.ok) continue;
    const reason = r.reason ?? `${r.cmd.type} rejected`;
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts].map(([reason, n]) => (n > 1 ? `${reason} (x${n})` : reason));
}

function threatenedBases(view: GameView): number {
  const cellPx = view.mapInfo.cellPx;
  const enemyArmy = view.visibleEnemies.filter((e) => MILITARY_KINDS.has(e.kind));
  let n = 0;
  for (const b of groupBases(view.myEntities, cellPx, 'B').bases) {
    if (hostilesNear(b.center, enemyArmy, cellPx) > 0) n++;
  }
  return n;
}

function countBuildings(view: GameView): string {
  const count = (list: GameView['myEntities']): number =>
    list.filter((e) => BUILDING_KINDS.has(e.kind)).length;
  return `${count(view.myEntities)}/${count(view.visibleEnemies)}`;
}

function attackTargetAlive(view: GameView, d: Directive | null): boolean {
  if (d === null || d.armyTarget.type !== 'attack') return true;
  const id = d.armyTarget.targetId;
  return view.visibleEnemies.some((e) => e.id === id);
}

// Coarse fingerprints of what each agent decides on. A changed fingerprint
// means the situation moved enough to justify another model call.
export function commanderSignature(view: GameView, current: Directive | null): string {
  const mine = armyValue(view.myEntities.filter((e) => MILITARY_KINDS.has(e.kind)));
  const theirs = armyValue(view.visibleEnemies.filter((e) => MILITARY_KINDS.has(e.kind)));
  const ratioBand = theirs === 0 ? 'x' : String(Math.round(Math.log2((mine + 1) / theirs) * 2));
  const targetAlive = attackTargetAlive(view, current);
  return [countBuildings(view), threatenedBases(view), ratioBand, targetAlive].join('|');
}

export function productionSignature(view: GameView, directive: Directive): string {
  let freeProducers = 0;
  let finished = 0;
  for (const e of view.myEntities) {
    if (e.underConstruction) continue;
    if (BUILDING_KINDS.has(e.kind)) finished++;
    if (PRODUCER_KINDS.has(e.kind) && (e.queueLength ?? 0) === 0) freeProducers++;
  }
  const bankBand = Math.min(5, Math.floor(view.resources.minerals / 200));
  return [
    freeProducers > 0,
    finished,
    bankBand,
    directiveCore(directive, view.mapInfo.cellPx),
    threatenedBases(view),
  ].join('|');
}

export function combatSignature(
  view: GameView,
  directive: Directive,
  squads: readonly Squad[],
): string {
  const squadState = squads
    .map((s) => `${s.label}${s.idle === s.unitIds.length ? 'i' : 'm'}${s.hostilesNear > 0 ? 'c' : ''}`)
    .join('');
  return [
    directive.setAtTick,
    squadState,
    threatenedBases(view),
    attackTargetAlive(view, directive),
  ].join('|');
}
