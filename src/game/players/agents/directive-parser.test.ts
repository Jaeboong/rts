import { describe, expect, it } from 'vitest';

import { parseDirective } from './directive-parser';

describe('parseDirective — happy path', () => {
  it('accepts a valid bare object with all 4 ArmyTarget kinds', () => {
    const cases: ReadonlyArray<Record<string, unknown>> = [
      {
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
      },
      {
        armyTarget: { type: 'defend' },
        expansionPriority: 'hold',
        productionFocus: 'tank_push',
        defensePosture: 'turtle',
      },
      {
        armyTarget: { type: 'attack', targetId: 99 },
        expansionPriority: 'now',
        productionFocus: 'marine_mass',
        defensePosture: 'aggressive',
      },
      {
        armyTarget: { type: 'attackMove', pos: { x: 320, y: 480 } },
        expansionPriority: 'soon',
        productionFocus: 'tech_up',
        defensePosture: 'neutral',
      },
    ];
    for (const obj of cases) {
      const r = parseDirective(JSON.stringify(obj), 100);
      expect(r.directive).not.toBeNull();
      expect(r.reason).toBeUndefined();
      if (r.directive === null) continue;
      expect(r.directive.setAtTick).toBe(100);
      expect(r.directive.armyTarget).toEqual(obj.armyTarget);
      expect(r.directive.expansionPriority).toBe(obj.expansionPriority);
      expect(r.directive.productionFocus).toBe(obj.productionFocus);
      expect(r.directive.defensePosture).toBe(obj.defensePosture);
    }
  });

  it('preserves notes when present and omits when absent', () => {
    const withNotes = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
        notes: 'tech up before push',
      }),
      50,
    );
    expect(withNotes.directive?.notes).toBe('tech up before push');

    const withoutNotes = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
      }),
      50,
    );
    expect(withoutNotes.directive?.notes).toBeUndefined();
  });

  it('strips ```json fences before parsing', () => {
    const raw = '```json\n{"armyTarget":{"type":"idle"},"expansionPriority":"soon","productionFocus":"balanced","defensePosture":"neutral"}\n```';
    const r = parseDirective(raw, 7);
    expect(r.directive).not.toBeNull();
    expect(r.directive?.armyTarget).toEqual({ type: 'idle' });
    expect(r.directive?.setAtTick).toBe(7);
  });

  it('strips bare ``` fences (no language tag)', () => {
    const raw = '```\n{"armyTarget":{"type":"idle"},"expansionPriority":"soon","productionFocus":"balanced","defensePosture":"neutral"}\n```';
    const r = parseDirective(raw, 7);
    expect(r.directive).not.toBeNull();
  });

  it('accepts a directive wrapped in an array (uses first element)', () => {
    const raw = JSON.stringify([
      {
        armyTarget: { type: 'defend' },
        expansionPriority: 'hold',
        productionFocus: 'balanced',
        defensePosture: 'turtle',
      },
    ]);
    const r = parseDirective(raw, 12);
    expect(r.directive).not.toBeNull();
    expect(r.directive?.armyTarget).toEqual({ type: 'defend' });
    expect(r.directive?.setAtTick).toBe(12);
  });
});

describe('parseDirective — failure paths', () => {
  it('returns null with a reason on invalid JSON', () => {
    const r = parseDirective('not json {{{', 0);
    expect(r.directive).toBeNull();
    expect(r.reason).toBe('invalid JSON');
  });

  it('rejects an empty array', () => {
    const r = parseDirective('[]', 0);
    expect(r.directive).toBeNull();
    expect(r.reason).toContain('array');
  });

  it('rejects an array whose first element is not an object', () => {
    const r = parseDirective('[42]', 0);
    expect(r.directive).toBeNull();
    expect(r.reason).toContain('object');
  });

  it('rejects when armyTarget is missing', () => {
    const r = parseDirective(
      JSON.stringify({
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
      }),
      0,
    );
    expect(r.directive).toBeNull();
    expect(r.reason).toContain('armyTarget');
  });

  it('rejects an unknown armyTarget type', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'sneak' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
      }),
      0,
    );
    expect(r.directive).toBeNull();
    expect(r.reason).toContain('armyTarget');
  });

  it('rejects attack without numeric targetId', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'attack' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
      }),
      0,
    );
    expect(r.directive).toBeNull();
    expect(r.reason).toContain('targetId');
  });

  it('rejects attack with non-integer targetId', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'attack', targetId: 'foo' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
      }),
      0,
    );
    expect(r.directive).toBeNull();
    expect(r.reason).toContain('targetId');
  });

  it('rejects attackMove without finite pos.x/pos.y', () => {
    const r1 = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'attackMove' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
      }),
      0,
    );
    expect(r1.directive).toBeNull();
    expect(r1.reason).toContain('pos');

    const r2 = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'attackMove', pos: { x: 1 } },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
      }),
      0,
    );
    expect(r2.directive).toBeNull();
    expect(r2.reason).toContain('pos');
  });

  it('rejects an unknown expansionPriority', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'maybe',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
      }),
      0,
    );
    expect(r.directive).toBeNull();
    expect(r.reason).toContain('expansionPriority');
  });

  it('rejects an unknown productionFocus', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'banana',
        defensePosture: 'neutral',
      }),
      0,
    );
    expect(r.directive).toBeNull();
    expect(r.reason).toContain('productionFocus');
  });

  it('rejects an unknown defensePosture', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'cower',
      }),
      0,
    );
    expect(r.directive).toBeNull();
    expect(r.reason).toContain('defensePosture');
  });

  it('rejects when notes is present but not a string', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
        notes: 42,
      }),
      0,
    );
    expect(r.directive).toBeNull();
    expect(r.reason).toContain('notes');
  });

  it('rejects when the parsed root is a primitive', () => {
    const r = parseDirective('"hello"', 0);
    expect(r.directive).toBeNull();
    expect(r.reason).toBeDefined();
  });
});

describe('parseDirective — buildHub (Phase 67)', () => {
  it('parses a valid buildHub with integer cell coords', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
        buildHub: { cellX: 220, cellY: 30 },
      }),
      75,
    );
    expect(r.directive).not.toBeNull();
    expect(r.reason).toBeUndefined();
    expect(r.directive?.buildHub).toEqual({ cellX: 220, cellY: 30 });
  });

  it('omits buildHub when absent (undefined)', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
      }),
      75,
    );
    expect(r.directive).not.toBeNull();
    expect(r.directive?.buildHub).toBeUndefined();
  });

  it('drops buildHub silently when fields are non-numeric strings (other fields still parse)', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'attack', targetId: 7 },
        expansionPriority: 'now',
        productionFocus: 'marine_mass',
        defensePosture: 'aggressive',
        buildHub: { cellX: '220', cellY: '30' },
      }),
      88,
    );
    // Whole directive must STILL parse — invalid buildHub is non-fatal.
    expect(r.directive).not.toBeNull();
    expect(r.reason).toBeUndefined();
    expect(r.directive?.buildHub).toBeUndefined();
    // Other fields preserved correctly.
    expect(r.directive?.armyTarget).toEqual({ type: 'attack', targetId: 7 });
    expect(r.directive?.expansionPriority).toBe('now');
    expect(r.directive?.productionFocus).toBe('marine_mass');
    expect(r.directive?.defensePosture).toBe('aggressive');
    expect(r.directive?.setAtTick).toBe(88);
  });

  it('drops buildHub silently when out of range [0, 255]', () => {
    const cases: ReadonlyArray<{ cellX: unknown; cellY: unknown }> = [
      { cellX: -1, cellY: 30 },
      { cellX: 256, cellY: 30 },
      { cellX: 50, cellY: 999 },
      { cellX: 50, cellY: -10 },
    ];
    for (const hub of cases) {
      const r = parseDirective(
        JSON.stringify({
          armyTarget: { type: 'idle' },
          expansionPriority: 'soon',
          productionFocus: 'balanced',
          defensePosture: 'neutral',
          buildHub: hub,
        }),
        0,
      );
      expect(r.directive).not.toBeNull();
      expect(r.directive?.buildHub).toBeUndefined();
    }
  });

  it('drops buildHub silently for non-integer / non-finite coords', () => {
    const cases: ReadonlyArray<{ cellX: unknown; cellY: unknown }> = [
      { cellX: 12.5, cellY: 30 },
      { cellX: NaN, cellY: 30 },
      { cellX: Infinity, cellY: 30 },
    ];
    for (const hub of cases) {
      const r = parseDirective(
        JSON.stringify({
          armyTarget: { type: 'idle' },
          expansionPriority: 'soon',
          productionFocus: 'balanced',
          defensePosture: 'neutral',
          buildHub: hub,
        }),
        0,
      );
      expect(r.directive).not.toBeNull();
      expect(r.directive?.buildHub).toBeUndefined();
    }
  });

  it('drops buildHub silently when the field is a primitive (not an object)', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
        buildHub: 'somewhere',
      }),
      0,
    );
    expect(r.directive).not.toBeNull();
    expect(r.directive?.buildHub).toBeUndefined();
  });

  it('drops buildHub silently when one of cellX / cellY is missing', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
        buildHub: { cellX: 100 },
      }),
      0,
    );
    expect(r.directive).not.toBeNull();
    expect(r.directive?.buildHub).toBeUndefined();
  });
});

// Phase 68-B parser coverage (stagingPos / harassTarget) lives in
// directive-parser-stagingharass.test.ts to keep this file under the project's
// 500-line ceiling.
