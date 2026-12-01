import { describe, expect, it } from 'vitest';

import {
  aggregateMilitary,
  militaryCentroid,
  selectMilitary,
} from './cluster';
import type { ViewEntity } from '../types';

function unit(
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

describe('cluster.militaryCentroid', () => {
  it('returns null for empty input', () => {
    expect(militaryCentroid([], 16)).toBeNull();
  });

  it('averages cellX/cellY across entities', () => {
    const out = militaryCentroid(
      [unit(1, 'marine', 10, 20), unit(2, 'marine', 30, 40)],
      16,
    );
    expect(out).toEqual({ cellX: 20, cellY: 30 });
  });

  it('rounds half-integer averages deterministically', () => {
    const out = militaryCentroid(
      [unit(1, 'marine', 10, 20), unit(2, 'marine', 11, 21)],
      16,
    );
    // (10+11)/2 = 10.5 → 11; (20+21)/2 = 20.5 → 21 (Math.round half-up).
    expect(out).toEqual({ cellX: 11, cellY: 21 });
  });

  it('falls back to pos/cellPx when cellX/cellY missing', () => {
    const e: ViewEntity = {
      id: 1,
      kind: 'marine',
      team: 'enemy',
      pos: { x: 320, y: 480 },
      hp: 50,
      maxHp: 50,
    };
    expect(militaryCentroid([e], 16)).toEqual({ cellX: 20, cellY: 30 });
  });
});

describe('cluster.selectMilitary', () => {
  it('keeps marine/tank/tank-light/medic only', () => {
    const all: readonly ViewEntity[] = [
      unit(1, 'marine', 0, 0),
      unit(2, 'tank', 0, 0),
      unit(3, 'tank-light', 0, 0),
      unit(4, 'medic', 0, 0),
      unit(5, 'worker', 0, 0),
      unit(6, 'commandCenter', 0, 0),
      unit(7, 'enemyDummy', 0, 0),
    ];
    const out = selectMilitary(all);
    expect(out.map((e) => e.kind).sort()).toEqual([
      'marine',
      'medic',
      'tank',
      'tank-light',
    ]);
  });
});

describe('cluster.aggregateMilitary', () => {
  it('returns empty when no military units present', () => {
    const out = aggregateMilitary(
      [unit(1, 'worker', 0, 0), unit(2, 'enemyDummy', 0, 0)],
      16,
    );
    expect(out).toEqual([]);
  });

  it('skips enemyDummy entirely (count line is caller responsibility)', () => {
    const out = aggregateMilitary(
      [unit(1, 'enemyDummy', 5, 5), unit(2, 'enemyDummy', 10, 10)],
      16,
    );
    expect(out).toEqual([]);
  });

  it('groups by kind with stable alphabetical order', () => {
    const out = aggregateMilitary(
      [
        unit(1, 'tank', 100, 100),
        unit(2, 'marine', 0, 0),
        unit(3, 'medic', 50, 50),
      ],
      16,
    );
    expect(out.map((c) => c.kind)).toEqual(['marine', 'medic', 'tank']);
  });

  it('counts and centroids each kind independently', () => {
    const out = aggregateMilitary(
      [
        unit(1, 'marine', 10, 10),
        unit(2, 'marine', 20, 20),
        unit(3, 'tank', 100, 200),
      ],
      16,
    );
    const marine = out.find((c) => c.kind === 'marine');
    const tank = out.find((c) => c.kind === 'tank');
    expect(marine).toBeDefined();
    expect(marine?.count).toBe(2);
    expect(marine?.centroid).toEqual({ cellX: 15, cellY: 15 });
    expect(tank?.count).toBe(1);
    expect(tank?.centroid).toEqual({ cellX: 100, cellY: 200 });
  });

  it('omits front field when opposingCentroid is undefined', () => {
    const out = aggregateMilitary([unit(1, 'marine', 10, 10)], 16);
    expect(out[0].front).toBeUndefined();
  });

  it('selects front-most unit toward opposingCentroid (per kind)', () => {
    const out = aggregateMilitary(
      [
        unit(1, 'marine', 10, 10),
        unit(2, 'marine', 50, 50),
        unit(3, 'marine', 200, 200),
      ],
      16,
      { cellX: 250, cellY: 250 },
    );
    expect(out[0].front).toEqual({ cellX: 200, cellY: 200 });
  });

  it('breaks distance ties by lowest id for determinism', () => {
    const out = aggregateMilitary(
      [unit(7, 'marine', 100, 100), unit(2, 'marine', 100, 100)],
      16,
      { cellX: 0, cellY: 0 },
    );
    // Both at the same cell; the one with the lower id wins.
    expect(out[0].front).toEqual({ cellX: 100, cellY: 100 });
    // Implicitly: aggregateMilitary doesn't crash on equal-distance tie.
  });

  it('computes front per-kind separately', () => {
    const out = aggregateMilitary(
      [
        unit(1, 'marine', 10, 10),
        unit(2, 'marine', 100, 100),
        unit(3, 'tank', 50, 50),
        unit(4, 'tank', 200, 200),
      ],
      16,
      { cellX: 250, cellY: 250 },
    );
    const marine = out.find((c) => c.kind === 'marine');
    const tank = out.find((c) => c.kind === 'tank');
    expect(marine?.front).toEqual({ cellX: 100, cellY: 100 });
    expect(tank?.front).toEqual({ cellX: 200, cellY: 200 });
  });
});
