import { beforeEach, describe, expect, it } from 'vitest';

import { CELL_PX, building, makeView, resetIds, unit } from '../prompts/test-fixtures';
import type { AICommand, GameView } from '../types';

import { AutoRally, rallyCell } from './auto-rally';
import { HarassManager, PushGate, holdPushes } from './combat-control';
import { parseDirective } from './directive-parser';
import type { Directive } from './types';

beforeEach(() => resetIds());

function directive(over: Partial<Directive> = {}): Directive {
  return {
    armyTarget: { type: 'idle' },
    expansionPriority: 'soon',
    productionFocus: 'balanced',
    defensePosture: 'neutral',
    setAtTick: 0,
    ...over,
  };
}

function px(cellX: number, cellY: number): { x: number; y: number } {
  return { x: cellX * CELL_PX + 8, y: cellY * CELL_PX + 8 };
}

describe('armyGoal parsing', () => {
  it('keeps valid unit goals and warns about the rest', () => {
    const r = parseDirective(
      JSON.stringify({
        armyTarget: { type: 'idle' },
        expansionPriority: 'soon',
        productionFocus: 'balanced',
        defensePosture: 'neutral',
        armyGoal: { tank: 8, marine: 20, worker: 5, medic: 0 },
      }),
      0,
    );
    expect(r.directive?.armyGoal).toEqual({ tank: 8, marine: 20 });
    expect(r.warnings).toHaveLength(2);
  });
});

describe('PushGate and holdPushes', () => {
  function scene(tanks: number): { view: GameView; d: Directive; marines: number[] } {
    const cc = building('commandCenter', 200, 10);
    const enemyCC = building('commandCenter', 10, 200, { team: 'player' });
    const marines = Array.from({ length: 6 }, (_, i) => unit('marine', 180 + i, 50));
    const armor = Array.from({ length: tanks }, (_, i) => unit('tank', 180 + i, 54));
    const view = makeView({ myEntities: [cc, ...marines, ...armor], visibleEnemies: [enemyCC] });
    const d = directive({
      armyTarget: { type: 'attack', targetId: enemyCC.id },
      armyGoal: { tank: 3 },
    });
    return { view, d, marines: marines.map((m) => m.id) };
  }

  it('redirects orders near the target to the gathering point until the goal is met', () => {
    const { view, d, marines } = scene(1);
    const gate = new PushGate().update(view, d);
    expect(gate.released).toBe(false);
    const cmds: AICommand[] = [
      { type: 'attackMove', unitIds: marines, target: px(17, 207) },
      { type: 'attackMove', unitIds: [marines[0]], target: px(190, 60) },
    ];
    const held = holdPushes(cmds, view, gate);
    expect(held.commands[0]).toMatchObject({ target: px(207, 17) });
    expect(held.commands[1]).toEqual(cmds[1]);
    expect(held.feedback[0]).toContain('1 order(s) toward the target were held at (207,17)');
    expect(held.feedback[0]).toContain('tank 1/3');
  });

  it('stays released for the same target after losses, and re-arms on a new target', () => {
    const gate = new PushGate();
    const ready = scene(3);
    expect(gate.update(ready.view, ready.d).released).toBe(true);
    const afterLosses = {
      ...ready.view,
      myEntities: ready.view.myEntities.filter((e) => e.kind !== 'tank'),
    };
    expect(gate.update(afterLosses, ready.d).released).toBe(true);
    const retarget: Directive = {
      ...ready.d,
      armyTarget: { type: 'attackMove', pos: px(100, 100) },
    };
    expect(gate.update(afterLosses, retarget).released).toBe(false);
  });

  it('never holds harass orders or non-offensive directives', () => {
    const { view, d, marines } = scene(0);
    const gate = new PushGate().update(view, d);
    const harass: AICommand = {
      type: 'attackMove',
      unitIds: marines,
      target: px(17, 207),
      retreat: { hpPct: 0.4, pos: px(207, 17) },
    };
    expect(holdPushes([harass], view, gate).commands).toEqual([harass]);
    expect(new PushGate().update(view, directive({ armyGoal: { tank: 9 } })).released).toBe(true);
  });
});

describe('HarassManager', () => {
  function army(n: number): GameView {
    const cc = building('commandCenter', 200, 10);
    const lights = Array.from({ length: 4 }, (_, i) => unit('tank-light', 180 + i, 40));
    const marines = Array.from({ length: n - 4 }, (_, i) =>
      unit('marine', 180 + (i % 10), 50 + Math.floor(i / 10)),
    );
    const tanks = [unit('tank', 190, 60)];
    const target = building('factory', 30, 180, { team: 'player' });
    return makeView({
      myEntities: [cc, ...lights, ...marines, ...tanks],
      visibleEnemies: [target],
    });
  }

  it('detaches up to seven fast units with auto-retreat, preferring tank-lights over marines and skipping tanks', () => {
    const view = army(20);
    const target = view.visibleEnemies[0];
    const mgr = new HarassManager();
    const [cmd] = mgr.update(
      view,
      directive({ harassTarget: { type: 'id', targetId: target.id } }),
    );
    expect(cmd.type).toBe('attackMove');
    if (cmd.type !== 'attackMove') return;
    expect(cmd.unitIds).toHaveLength(7);
    const kinds = cmd.unitIds.map((id) => view.myEntities.find((e) => e.id === id)?.kind);
    expect(kinds.filter((k) => k === 'tank-light')).toHaveLength(4);
    expect(kinds).not.toContain('tank');
    expect(cmd.retreat).toEqual({ hpPct: 0.4, pos: px(207, 17) });
    expect(mgr.memberIds().size).toBe(7);
  });

  it('does not reissue while the detachment is intact, and dissolves when the order ends', () => {
    const view = army(20);
    const d = directive({ harassTarget: { type: 'pos', pos: px(30, 180) } });
    const mgr = new HarassManager();
    mgr.update(view, d);
    const members = mgr.memberIds();
    const busy: GameView = {
      ...view,
      tick: 5,
      myEntities: view.myEntities.map((e) =>
        members.has(e.id) ? { ...e, commandType: 'attackMove' } : e,
      ),
    };
    expect(mgr.update(busy, d)).toEqual([]);
    expect(mgr.update(busy, directive())).toEqual([]);
    expect(mgr.memberIds().size).toBe(0);
  });

  it('leaves a small army alone and stops when the target is gone', () => {
    const toPos = directive({ harassTarget: { type: 'pos', pos: px(30, 180) } });
    expect(new HarassManager().update(army(10), toPos)).toEqual([]);
    const gone = directive({ harassTarget: { type: 'id', targetId: 99999 } });
    expect(new HarassManager().update(army(20), gone)).toEqual([]);
  });
});

describe('AutoRally', () => {
  it('rallies to staging, then the hub, then a point outside the home base', () => {
    const view = makeView({ myEntities: [building('commandCenter', 200, 10)] });
    const both = directive({ stagingPos: px(60, 80), buildHub: { cellX: 1, cellY: 2 } });
    expect(rallyCell(view, both)).toEqual({ cellX: 60, cellY: 80 });
    const hub = directive({ buildHub: { cellX: 190, cellY: 40 } });
    expect(rallyCell(view, hub)).toEqual({ cellX: 190, cellY: 40 });
    const home = rallyCell(view, directive());
    expect(home).not.toBeNull();
    expect(home?.cellX).toBeLessThan(207);
    expect(home?.cellY).toBeGreaterThan(17);
    expect(rallyCell(makeView(), directive())).toBeNull();
  });

  it('sets each producer once, again when the point moves, and retries an unset rally later', () => {
    const rax = building('barracks', 180, 30);
    const fac = building('factory', 220, 30, { underConstruction: true });
    const view = makeView({ myEntities: [building('commandCenter', 200, 10), rax, fac] });
    const rally = new AutoRally();
    const d = directive({ buildHub: { cellX: 190, cellY: 40 } });
    expect(rally.update(view, d)).toEqual([
      { type: 'setRally', buildingId: rax.id, pos: px(190, 40) },
    ]);
    expect(rally.update({ ...view, tick: 100 }, d)).toEqual([]);
    expect(rally.update({ ...view, tick: 700 }, d)).toHaveLength(1);
    const moved = directive({ stagingPos: px(60, 80) });
    expect(rally.update({ ...view, tick: 705 }, moved)).toEqual([
      { type: 'setRally', buildingId: rax.id, pos: px(60, 80) },
    ]);
  });
});
