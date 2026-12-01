import { describe, expect, it } from 'vitest';

import { UNIT_PRODUCTION } from '../../balance';

import {
  affordableCount,
  armyValue,
  factoriesSustained,
  formatCostLines,
  unitValue,
} from './costs';

describe('costs', () => {
  it('cost lines come from balance, not hand-written numbers', () => {
    const [units, buildings] = formatCostLines();
    const tank = UNIT_PRODUCTION.tank;
    expect(tank).toBeDefined();
    expect(units).toContain(`tank ${tank?.cost}M+${tank?.gasCost}G ${tank?.seconds}s (factory)`);
    expect(units).toContain('marine 50M 15s (barracks)');
    expect(buildings).toContain('supplyDepot free 5x5');
    expect(buildings).toContain('factory 400M+200G 10x9');
  });

  it('unitValue sums minerals and gas; unknown kinds are worth 0', () => {
    expect(unitValue('tank')).toBe(350);
    expect(unitValue('marine')).toBe(50);
    expect(unitValue('commandCenter')).toBe(0);
  });

  it('armyValue totals a mixed list', () => {
    const mk = (id: number, kind: string) => ({
      id,
      kind,
      team: 'enemy' as const,
      pos: { x: 0, y: 0 },
      hp: 1,
      maxHp: 1,
    });
    expect(armyValue([mk(1, 'marine'), mk(2, 'marine'), mk(3, 'tank')])).toBe(450);
  });

  it('one refinery sustains one factory, three sustain three', () => {
    expect(factoriesSustained(0)).toBe(0);
    expect(factoriesSustained(1)).toBe(1);
    expect(factoriesSustained(3)).toBe(3);
  });

  it('affordableCount is limited by the scarcer resource', () => {
    expect(affordableCount('marine', 260, 0)).toBe(5);
    expect(affordableCount('tank', 1000, 150)).toBe(1);
    expect(affordableCount('nonsense', 1000, 1000)).toBe(0);
  });
});
