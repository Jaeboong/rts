import type { GameView, ViewEntity } from '../types';

export const CELL_PX = 16;

let nextId = 1;

export function resetIds(): void {
  nextId = 1;
}

export function unit(
  kind: string,
  cellX: number,
  cellY: number,
  extra: Partial<ViewEntity> = {},
): ViewEntity {
  const hp = extra.maxHp ?? 60;
  return {
    id: nextId++,
    kind,
    team: 'enemy',
    pos: { x: cellX * CELL_PX + 8, y: cellY * CELL_PX + 8 },
    hp,
    maxHp: hp,
    ...extra,
  };
}

const SIZES: Record<string, readonly [number, number]> = {
  commandCenter: [15, 15],
  barracks: [7, 14],
  factory: [10, 9],
  turret: [5, 5],
  refinery: [5, 5],
  supplyDepot: [5, 5],
  mineralNode: [5, 5],
  gasGeyser: [5, 5],
};

export function building(
  kind: string,
  cellX: number,
  cellY: number,
  extra: Partial<ViewEntity> = {},
): ViewEntity {
  const [w, h] = SIZES[kind] ?? [1, 1];
  const hp = extra.maxHp ?? 1000;
  return {
    id: nextId++,
    kind,
    team: 'enemy',
    pos: { x: (cellX + w / 2) * CELL_PX, y: (cellY + h / 2) * CELL_PX },
    hp,
    maxHp: hp,
    cellX,
    cellY,
    queueLength: kind === 'commandCenter' || kind === 'barracks' || kind === 'factory' ? 0 : undefined,
    ...extra,
  };
}

export function makeView(partial: Partial<GameView> = {}): GameView {
  return {
    tick: 0,
    resources: { minerals: 500, gas: 200 },
    myEntities: [],
    visibleEnemies: [],
    visibleResources: [],
    mapInfo: { w: 256, h: 256, cellPx: CELL_PX },
    income: { minerals: 0, gas: 0 },
    ...partial,
  };
}

// Occupancy probe over explicit blocked rectangles; everything else inside the map is free.
export function probeFor(
  blocked: readonly (readonly [number, number, number, number])[],
  mapSize: number = 256,
): NonNullable<GameView['isFootprintFree']> {
  return (x, y, w, h) => {
    if (x < 0 || y < 0 || x + w > mapSize || y + h > mapSize) return false;
    for (const [bx, by, bw, bh] of blocked) {
      if (x < bx + bw && bx < x + w && y < by + bh && by < y + h) return false;
    }
    return true;
  };
}
