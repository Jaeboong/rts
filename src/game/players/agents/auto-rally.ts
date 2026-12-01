import { groupBases } from '../prompts/bases';
import { cellCenterPx, pxToCell, type Cell } from '../prompts/geometry';
import type { AICommand, GameView } from '../types';

import type { Directive } from './types';

const RETRY_TICKS = 600;
const HOME_OFFSET_CELLS = 12;
const RALLY_KINDS: ReadonlySet<string> = new Set(['barracks', 'factory']);

// Where fresh units should collect: the commander's staging point when one is
// set, else its build hub, else a spot just outside the first base toward the
// middle of the map. One shared point means reinforcements arrive as a group
// instead of trickling to wherever each building happens to stand.
export function rallyCell(view: GameView, d: Directive): Cell | null {
  const cellPx = view.mapInfo.cellPx;
  if (d.stagingPos) return pxToCell(d.stagingPos, cellPx);
  if (d.buildHub) return { cellX: d.buildHub.cellX, cellY: d.buildHub.cellY };
  const [home] = groupBases(view.myEntities, cellPx, 'B').bases;
  if (!home) return null;
  const midX = view.mapInfo.w / 2;
  const midY = view.mapInfo.h / 2;
  const dx = midX - home.center.cellX;
  const dy = midY - home.center.cellY;
  const len = Math.hypot(dx, dy) || 1;
  return {
    cellX: Math.round(home.center.cellX + (dx / len) * HOME_OFFSET_CELLS),
    cellY: Math.round(home.center.cellY + (dy / len) * HOME_OFFSET_CELLS),
  };
}

// Keeps every barracks and factory rallied to the shared point, so the model
// never has to. Re-issues when the point moves, and retries a building whose
// rally is still unset (the engine refuses rallies too close to the enemy).
export class AutoRally {
  private readonly issued = new Map<number, { key: string; tick: number }>();

  update(view: GameView, d: Directive): readonly AICommand[] {
    const cell = rallyCell(view, d);
    if (cell === null) return [];
    const key = `${cell.cellX},${cell.cellY}`;
    const pos = cellCenterPx(cell, view.mapInfo.cellPx);
    const out: AICommand[] = [];
    const alive = new Set<number>();
    for (const b of view.myEntities) {
      if (!RALLY_KINDS.has(b.kind) || b.underConstruction) continue;
      alive.add(b.id);
      const prev = this.issued.get(b.id);
      const moved = prev === undefined || prev.key !== key;
      const retry =
        prev !== undefined && b.rally === undefined && view.tick - prev.tick >= RETRY_TICKS;
      if (!moved && !retry) continue;
      this.issued.set(b.id, { key, tick: view.tick });
      out.push({ type: 'setRally', buildingId: b.id, pos });
    }
    for (const id of [...this.issued.keys()]) if (!alive.has(id)) this.issued.delete(id);
    return out;
  }
}
