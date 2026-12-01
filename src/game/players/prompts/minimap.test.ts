import { describe, expect, it } from 'vitest';

import { MINIMAP_COLS, MINIMAP_ROWS, priorityOf, renderMinimap } from './minimap';
import type { GameView, ViewEntity } from '../types';

function entity(
  id: number,
  kind: string,
  cellX: number,
  cellY: number,
): ViewEntity {
  return {
    id,
    kind,
    team: 'enemy',
    pos: { x: cellX * 16, y: cellY * 16 },
    hp: 50,
    maxHp: 50,
    cellX,
    cellY,
  };
}

function makeView(overrides: Partial<GameView> = {}): GameView {
  return {
    tick: 100,
    resources: { minerals: 0, gas: 0 },
    myEntities: [],
    visibleEnemies: [],
    visibleResources: [],
    mapInfo: { w: 128, h: 128, cellPx: 16 },
    ...overrides,
  };
}

describe('minimap', () => {
  it('exports MINIMAP_COLS=32 and MINIMAP_ROWS=16', () => {
    expect(MINIMAP_COLS).toBe(32);
    expect(MINIMAP_ROWS).toBe(16);
  });

  it('renders a 32x16 grid of dots when world is empty', () => {
    const grid = renderMinimap(makeView());
    expect(grid).toHaveLength(16);
    for (const row of grid) {
      expect(row).toHaveLength(32);
      expect(/^\.{32}$/.test(row)).toBe(true);
    }
  });

  it('places M at top-left for an entity at (0,0)', () => {
    const grid = renderMinimap(
      makeView({ myEntities: [entity(1, 'worker', 0, 0)] }),
    );
    expect(grid[0][0]).toBe('M');
  });

  it('places E at bottom-right for an entity at the map far corner', () => {
    const grid = renderMinimap(
      makeView({ visibleEnemies: [entity(1, 'marine', 127, 127)] }),
    );
    expect(grid[15][31]).toBe('E');
  });

  it('priority: enemy > my > resource on collision (same downsampled cell)', () => {
    const grid = renderMinimap(
      makeView({
        myEntities: [entity(1, 'worker', 0, 0)],
        visibleResources: [entity(2, 'mineralNode', 0, 0)],
        visibleEnemies: [entity(3, 'enemyDummy', 0, 0)],
      }),
    );
    expect(grid[0][0]).toBe('E');
  });

  it('priorityOf returns 3/2/1/0 for E/M/R/.', () => {
    expect(priorityOf('E')).toBe(3);
    expect(priorityOf('M')).toBe(2);
    expect(priorityOf('R')).toBe(1);
    expect(priorityOf('.')).toBe(0);
  });
});
