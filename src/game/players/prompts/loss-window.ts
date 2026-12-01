import type { GameView } from '../types';

import { formatComposition } from './geometry';

const DEFAULT_WINDOW_TICKS = 1200;
const TRACKED_KINDS: ReadonlySet<string> = new Set([
  'worker',
  'marine',
  'tank',
  'tank-light',
  'medic',
  'commandCenter',
  'barracks',
  'factory',
  'turret',
  'refinery',
  'supplyDepot',
]);

interface Sample {
  readonly tick: number;
  readonly side: 'lost' | 'killed';
  readonly kind: string;
}

export interface LossSummary {
  readonly windowSec: number;
  readonly lost: ReadonlyMap<string, number>;
  readonly killed: ReadonlyMap<string, number>;
}

// Rolling tally of entities that vanished between consecutive views. With fog
// off, an id missing from the next view is a death, so no attacker lookup is
// needed and the report stays one line however large the fight.
export class LossWindow {
  private readonly windowTicks: number;
  private prevMine: Map<number, string> | null = null;
  private prevEnemy: Map<number, string> = new Map();
  private samples: Sample[] = [];

  constructor(windowTicks: number = DEFAULT_WINDOW_TICKS) {
    this.windowTicks = windowTicks;
  }

  update(view: GameView): void {
    const mine = new Map<number, string>();
    for (const e of view.myEntities) mine.set(e.id, e.kind);
    const enemy = new Map<number, string>();
    for (const e of view.visibleEnemies) enemy.set(e.id, e.kind);
    if (this.prevMine !== null) {
      this.record(this.prevMine, mine, 'lost', view.tick);
      this.record(this.prevEnemy, enemy, 'killed', view.tick);
    }
    this.prevMine = mine;
    this.prevEnemy = enemy;
    const cutoff = view.tick - this.windowTicks;
    if (this.samples.length > 0 && this.samples[0].tick < cutoff) {
      this.samples = this.samples.filter((s) => s.tick >= cutoff);
    }
  }

  summary(): LossSummary {
    const lost = new Map<string, number>();
    const killed = new Map<string, number>();
    for (const s of this.samples) {
      const into = s.side === 'lost' ? lost : killed;
      into.set(s.kind, (into.get(s.kind) ?? 0) + 1);
    }
    return { windowSec: Math.round(this.windowTicks / 20), lost, killed };
  }

  private record(
    prev: ReadonlyMap<number, string>,
    curr: ReadonlyMap<number, string>,
    side: Sample['side'],
    tick: number,
  ): void {
    for (const [id, kind] of prev) {
      if (curr.has(id) || !TRACKED_KINDS.has(kind)) continue;
      this.samples.push({ tick, side, kind });
    }
  }
}

export function formatLossLine(s: LossSummary | undefined): string | null {
  if (!s || (s.lost.size === 0 && s.killed.size === 0)) return null;
  return `Last ${s.windowSec}s: lost ${formatComposition(s.lost)} | killed ${formatComposition(s.killed)}`;
}
