import { describe, expect, it } from 'vitest';

import { parseDirective } from './directive-parser';

/**
 * Phase 68-B parser coverage. Lives in its own file so directive-parser.test.ts
 * stays under the project's 500-line ceiling — sibling-file pattern follows
 * command-applier.test.ts / command-applier-build.test.ts precedent.
 */

describe('parseDirective — stagingPos (Phase 68-B)', () => {
  it('parses a valid pixel-coord stagingPos (floats allowed)', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'attackMove', pos: { x: 1000, y: 2000 } },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'aggressive',
        stagingPos: { x: 512.5, y: 1024.25 },
      }),
      99,
    );
    expect(r.directive).not.toBeNull();
    expect(r.directive?.stagingPos).toEqual({ x: 512.5, y: 1024.25 });
  });

  it('omits stagingPos when absent', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
      }),
      0,
    );
    expect(r.directive).not.toBeNull();
    expect(r.directive?.stagingPos).toBeUndefined();
  });

  it('drops stagingPos silently when malformed (other fields still parse)', () => {
    const cases: ReadonlyArray<unknown> = [
      'string-not-object',
      { x: 'not-a-number', y: 100 },
      { x: NaN, y: 100 },
      { x: 100, y: Infinity },
      { x: 100 }, // y missing
      null,
    ];
    for (const stagingPos of cases) {
      const r = parseDirective(
        JSON.stringify({
          armyTarget: { type: 'idle' },
          expansionPriority: 'soon',
          productionFocus: 'balanced',
          defensePosture: 'neutral',
          stagingPos,
        }),
        0,
      );
      // Parent directive still parses — only stagingPos drops.
      expect(r.directive).not.toBeNull();
      expect(r.reason).toBeUndefined();
      expect(r.directive?.stagingPos).toBeUndefined();
      // Sanity: the rest of the directive survived unchanged.
      expect(r.directive?.armyTarget).toEqual({ type: 'idle' });
    }
  });
});

describe('parseDirective — harassTarget (Phase 68-B)', () => {
  it('parses a valid pos-shape harass directive', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'attack', targetId: 12 },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'aggressive',
        harassTarget: { type: 'pos', pos: { x: 800.5, y: 1200 } },
      }),
      33,
    );
    expect(r.directive).not.toBeNull();
    expect(r.directive?.harassTarget).toEqual({
      type: 'pos',
      pos: { x: 800.5, y: 1200 },
    });
  });

  it('parses a valid id-shape harass directive', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'attack', targetId: 12 },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'aggressive',
        harassTarget: { type: 'id', targetId: 7 },
      }),
      33,
    );
    expect(r.directive).not.toBeNull();
    expect(r.directive?.harassTarget).toEqual({ type: 'id', targetId: 7 });
  });

  it('omits harassTarget when absent', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
      }),
      0,
    );
    expect(r.directive).not.toBeNull();
    expect(r.directive?.harassTarget).toBeUndefined();
  });

  it('drops harassTarget when both pos and targetId are present (ambiguous)', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
        harassTarget: {
          type: 'pos',
          pos: { x: 1, y: 2 },
          targetId: 5,
        },
      }),
      0,
    );
    expect(r.directive).not.toBeNull();
    expect(r.directive?.harassTarget).toBeUndefined();
  });

  it('drops harassTarget when type is unknown or missing', () => {
    const cases: ReadonlyArray<unknown> = [
      { type: 'sneak', pos: { x: 1, y: 2 } },
      { pos: { x: 1, y: 2 } }, // type missing
      { type: 'pos' }, // pos missing
      { type: 'pos', pos: { x: 'foo', y: 2 } },
      { type: 'id', targetId: 'seven' },
      { type: 'id', targetId: -1 },
      { type: 'id', targetId: 1.5 },
      'just-a-string',
    ];
    for (const harassTarget of cases) {
      const r = parseDirective(
        JSON.stringify({
          armyTarget: { type: 'idle' },
          expansionPriority: 'soon',
          productionFocus: 'balanced',
          defensePosture: 'neutral',
          harassTarget,
        }),
        0,
      );
      expect(r.directive).not.toBeNull();
      expect(r.directive?.harassTarget).toBeUndefined();
    }
  });

  it('preserves harassTarget alongside stagingPos and buildHub on a single directive', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'attackMove', pos: { x: 100, y: 200 } },
        expansionPriority: 'now',
        productionFocus: 'tank_push',
        defensePosture: 'aggressive',
        buildHub: { cellX: 50, cellY: 60 },
        stagingPos: { x: 80, y: 90 },
        harassTarget: { type: 'id', targetId: 42 },
      }),
      77,
    );
    expect(r.directive).not.toBeNull();
    expect(r.directive?.buildHub).toEqual({ cellX: 50, cellY: 60 });
    expect(r.directive?.stagingPos).toEqual({ x: 80, y: 90 });
    expect(r.directive?.harassTarget).toEqual({ type: 'id', targetId: 42 });
  });
});
