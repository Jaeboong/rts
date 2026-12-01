import { shortArmyTarget } from '../prompts/common';
import {
  MILITARY_KINDS,
  cellCenterPx,
  centerCell,
  chebyshev,
  fmtCell,
  pxToCell,
  type Cell,
} from '../prompts/geometry';
import { musterState, type Muster } from '../prompts/muster';
import type { AICommand, GameView, ViewEntity } from '../types';

import type { Directive } from './types';

const HOLD_RADIUS_CELLS = 25;
const HARASS_SIZE = 7;
const HARASS_MIN_ALIVE = 3;
const HARASS_MIN_ARMY = 16;
const HARASS_RETREAT_HP_PCT = 0.4;
const HARASS_REISSUE_TICKS = 200;
const HARASS_KIND_ORDER: readonly string[] = ['tank-light', 'marine'];

export interface GateState {
  readonly released: boolean;
  readonly muster: Muster;
}

// Latches the moment an ordered attack is allowed to go in. Once the army
// goal and staging were satisfied for a target, losses during the fight must
// not pull the army back, so the release sticks until the target changes.
export class PushGate {
  private releasedKey: string | null = null;

  update(view: GameView, d: Directive): GateState {
    const muster = musterState(view, d);
    if (!muster.offensive) {
      this.releasedKey = null;
      return { released: true, muster };
    }
    const key = shortArmyTarget(d.armyTarget, view.mapInfo.cellPx);
    if (muster.ready) this.releasedKey = key;
    return { released: this.releasedKey === key, muster };
  }
}

export interface HeldOrders {
  readonly commands: readonly AICommand[];
  readonly feedback: readonly string[];
}

// While the push is not released, any order that would walk units to the
// attack target is sent to the gathering point instead.
export function holdPushes(
  commands: readonly AICommand[],
  view: GameView,
  gate: GateState,
): HeldOrders {
  const { muster } = gate;
  if (gate.released || muster.targetCell === null || muster.holdCell === null) {
    return { commands, feedback: [] };
  }
  const cellPx = view.mapInfo.cellPx;
  const target = muster.targetCell;
  const hold = cellCenterPx(muster.holdCell, cellPx);
  let held = 0;
  const out = commands.map((cmd) => {
    if (cmd.type !== 'attackMove' || cmd.retreat !== undefined) return cmd;
    if (chebyshev(pxToCell(cmd.target, cellPx), target) > HOLD_RADIUS_CELLS) return cmd;
    held++;
    return { ...cmd, target: hold };
  });
  if (held === 0) return { commands: out, feedback: [] };
  return {
    commands: out,
    feedback: [
      `${held} order(s) toward the target were held at ${fmtCell(muster.holdCell)} because the push is not released (${muster.lines.join('; ')})`,
    ],
  };
}

// Runs the commander's harass order without the model: picks a few fast units
// from a large enough army, sends them with auto-retreat armed, tops the
// detachment up when it is worn down, and dissolves it when the order ends.
export class HarassManager {
  private ids = new Set<number>();
  private key: string | null = null;
  private lastIssueTick = Number.NEGATIVE_INFINITY;

  memberIds(): ReadonlySet<number> {
    return this.ids;
  }

  update(view: GameView, d: Directive): readonly AICommand[] {
    const cellPx = view.mapInfo.cellPx;
    const h = d.harassTarget;
    if (!h) {
      this.ids = new Set();
      this.key = null;
      return [];
    }
    const key = h.type === 'id' ? `#${h.targetId}` : `${h.pos.x},${h.pos.y}`;
    if (key !== this.key) {
      this.ids = new Set();
      this.key = key;
      this.lastIssueTick = Number.NEGATIVE_INFINITY;
    }
    const targetPx =
      h.type === 'pos' ? h.pos : view.visibleEnemies.find((e) => e.id === h.targetId)?.pos;
    if (targetPx === undefined) {
      this.ids = new Set();
      return [];
    }

    const army = view.myEntities.filter((e) => MILITARY_KINDS.has(e.kind));
    const byId = new Map(army.map((e) => [e.id, e]));
    for (const id of [...this.ids]) if (!byId.has(id)) this.ids.delete(id);

    let changed = false;
    if (this.ids.size < HARASS_MIN_ALIVE && army.length >= HARASS_MIN_ARMY) {
      for (const u of pickDetachment(army, this.ids, pxToCell(targetPx, cellPx), cellPx)) {
        this.ids.add(u.id);
        changed = true;
      }
    }
    if (this.ids.size === 0) return [];

    const members = [...this.ids].map((id) => byId.get(id)).filter((u) => u !== undefined);
    const stalled = members.some((u) => u.commandType === undefined && u.hp / u.maxHp > 0.6);
    const due = view.tick - this.lastIssueTick >= HARASS_REISSUE_TICKS;
    if (!changed && !(stalled && due)) return [];
    this.lastIssueTick = view.tick;
    const home = nearestCC(view, pxToCell(targetPx, cellPx), cellPx);
    return [
      {
        type: 'attackMove',
        unitIds: [...this.ids].sort((a, b) => a - b),
        target: { x: targetPx.x, y: targetPx.y },
        ...(home
          ? { retreat: { hpPct: HARASS_RETREAT_HP_PCT, pos: cellCenterPx(home, cellPx) } }
          : {}),
      },
    ];
  }
}

function pickDetachment(
  army: readonly ViewEntity[],
  taken: ReadonlySet<number>,
  target: Cell,
  cellPx: number,
): readonly ViewEntity[] {
  const want = HARASS_SIZE - taken.size;
  const pool = army
    .filter((u) => !taken.has(u.id) && HARASS_KIND_ORDER.includes(u.kind))
    .sort(
      (a, b) =>
        HARASS_KIND_ORDER.indexOf(a.kind) - HARASS_KIND_ORDER.indexOf(b.kind) ||
        chebyshev(centerCell(a, cellPx), target) - chebyshev(centerCell(b, cellPx), target) ||
        a.id - b.id,
    );
  return pool.slice(0, Math.max(0, want));
}

function nearestCC(view: GameView, from: Cell, cellPx: number): Cell | null {
  let best: Cell | null = null;
  let bestDist = Infinity;
  for (const e of view.myEntities) {
    if (e.kind !== 'commandCenter') continue;
    const c = centerCell(e, cellPx);
    const d = chebyshev(c, from);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}
