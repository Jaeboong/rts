import { describe, expect, it } from 'vitest';

import type { ArmyTarget, Directive } from './types';
import { DEFAULT_DIRECTIVE } from './types';

describe('DEFAULT_DIRECTIVE', () => {
  it('has the documented sentinel shape', () => {
    expect(DEFAULT_DIRECTIVE.armyTarget).toEqual({ type: 'idle' });
    expect(DEFAULT_DIRECTIVE.expansionPriority).toBe('soon');
    expect(DEFAULT_DIRECTIVE.productionFocus).toBe('balanced');
    expect(DEFAULT_DIRECTIVE.defensePosture).toBe('neutral');
    expect(DEFAULT_DIRECTIVE.setAtTick).toBe(-1);
    expect(DEFAULT_DIRECTIVE.notes).toBeUndefined();
  });

  it('is structurally a valid Directive (compile-time satisfaction)', () => {
    const d: Directive = DEFAULT_DIRECTIVE;
    expect(d).toBe(DEFAULT_DIRECTIVE);
  });
});

describe('ArmyTarget variants', () => {
  it('exhaustive switch covers all four union members', () => {
    const variants: readonly ArmyTarget[] = [
      { type: 'attack', targetId: 42 },
      { type: 'attackMove', pos: { x: 100, y: 200 } },
      { type: 'defend' },
      { type: 'idle' },
    ];

    const labels: string[] = [];
    for (const v of variants) {
      switch (v.type) {
        case 'attack':
          labels.push(`attack:${v.targetId}`);
          break;
        case 'attackMove':
          labels.push(`attackMove:${v.pos.x},${v.pos.y}`);
          break;
        case 'defend':
          labels.push('defend');
          break;
        case 'idle':
          labels.push('idle');
          break;
        default: {
          const _exhaustive: never = v;
          void _exhaustive;
          throw new Error('unreachable');
        }
      }
    }

    expect(labels).toEqual([
      'attack:42',
      'attackMove:100,200',
      'defend',
      'idle',
    ]);
  });
});
