import { describe, expect, it } from 'vitest';

import type { ViewEntity } from '../types';

import {
  anchorCell,
  cellCenterPx,
  centerCell,
  formatClock,
  formatComposition,
  manhattan,
} from './geometry';

function ent(partial: Partial<ViewEntity> & { id: number; kind: string }): ViewEntity {
  return { team: 'enemy', pos: { x: 0, y: 0 }, hp: 10, maxHp: 10, ...partial };
}

describe('geometry', () => {
  it('anchorCell prefers the building top-left, centerCell uses pos', () => {
    const cc = ent({ id: 1, kind: 'commandCenter', cellX: 10, cellY: 20, pos: { x: 280, y: 440 } });
    expect(anchorCell(cc, 16)).toEqual({ cellX: 10, cellY: 20 });
    expect(centerCell(cc, 16)).toEqual({ cellX: 17, cellY: 27 });
  });

  it('cellCenterPx returns the middle of the cell', () => {
    expect(cellCenterPx({ cellX: 18, cellY: 214 }, 16)).toEqual({ x: 296, y: 3432 });
  });

  it('formatClock converts 20Hz ticks to mm:ss', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(15605)).toBe('13:00');
  });

  it('formatComposition lists kinds in a stable order and skips zeros', () => {
    const counts = new Map([['tank', 2], ['marine', 5], ['medic', 0]]);
    expect(formatComposition(counts)).toBe('5 marine, 2 tank');
    expect(formatComposition(new Map())).toBe('none');
  });

  it('manhattan sums axis distances', () => {
    expect(manhattan({ cellX: 1, cellY: 1 }, { cellX: 4, cellY: 5 })).toBe(7);
  });
});
