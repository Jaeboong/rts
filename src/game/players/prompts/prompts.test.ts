import { beforeEach, describe, expect, it } from 'vitest';

import type { Directive } from '../agents/types';
import { DEFAULT_DIRECTIVE } from '../agents/types';
import type { GameView } from '../types';

import { buildCombatPrompt } from './combat-prompt';
import { buildCommanderPrompt } from './commander-prompt';
import { buildProductionPrompt } from './production-prompt';
import { CELL_PX, building, makeView, probeFor, resetIds, unit } from './test-fixtures';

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

function midGame(): { view: GameView; ids: Record<string, number> } {
  const cc = building('commandCenter', 200, 10);
  const rax = building('barracks', 185, 30, { queueLength: 0 });
  const busy = building('barracks', 170, 30, {
    queueLength: 2,
    producing: 'marine',
    producingRemainingSec: 8.2,
    rally: { x: 100, y: 100 },
  });
  const fac = building('factory', 220, 30);
  const halfBuilt = building('factory', 235, 30, { underConstruction: true });
  const depot = building('supplyDepot', 190, 12);
  const workers = Array.from({ length: 8 }, (_, i) =>
    unit('worker', 195 + i, 14, { maxHp: 40, commandType: i === 0 ? undefined : 'gather' }),
  );
  const army = Array.from({ length: 6 }, (_, i) => unit('marine', 180 + i, 50));
  const tank = unit('tank', 183, 52, { maxHp: 150 });
  const enemyCC = building('commandCenter', 10, 200, { team: 'player', maxHp: 1500 });
  const enemyTurret = building('turret', 30, 195, { team: 'player', maxHp: 200 });
  const enemyArmy = Array.from({ length: 4 }, (_, i) => unit('marine', 40 + i, 180, { team: 'player' }));
  const claimed = building('mineralNode', 190, 12, { team: 'neutral' });
  const freeNode = building('mineralNode', 196, 4, { team: 'neutral' });
  const farNode = building('mineralNode', 100, 120, { team: 'neutral' });
  const geyser = building('gasGeyser', 210, 2, { team: 'neutral' });
  const view = makeView({
    tick: 2400,
    resources: { minerals: 640, gas: 90 },
    income: { minerals: 412.4, gas: 0 },
    myEntities: [cc, rax, busy, fac, halfBuilt, depot, ...workers, ...army, tank],
    visibleEnemies: [enemyCC, enemyTurret, ...enemyArmy],
    visibleResources: [claimed, freeNode, farNode, geyser],
    isFootprintFree: probeFor([
      [200, 10, 15, 15],
      [185, 30, 7, 14],
      [170, 30, 7, 14],
      [220, 30, 10, 9],
      [235, 30, 10, 9],
      [100, 120, 5, 5],
    ]),
  });
  return {
    view,
    ids: {
      cc: cc.id,
      rax: rax.id,
      busy: busy.id,
      fac: fac.id,
      halfBuilt: halfBuilt.id,
      enemyCC: enemyCC.id,
      enemyTurret: enemyTurret.id,
      freeNode: freeNode.id,
      farNode: farNode.id,
      geyser: geyser.id,
    },
  };
}

describe('buildProductionPrompt', () => {
  it('shows queue depth per producer instead of calling every building idle', () => {
    const { view, ids } = midGame();
    const p = buildProductionPrompt(view, directive());
    expect(p).toContain(`#${ids.rax} q0`);
    expect(p).toContain(`#${ids.busy} q2 marine 9s`);
    expect(p).toContain(`under construction: factory #${ids.halfBuilt}`);
    expect(p).not.toContain('no rally set');
    expect(p).not.toContain('Idle production NOW');
  });

  it('computes capacity and gas sustain from balance', () => {
    const { view } = midGame();
    const p = buildProductionPrompt(view, directive());
    expect(p).toContain('Workers: 8 (1 idle), capacity 6 = 1 depots x 6. OVER capacity by 2');
    expect(p).toContain('Gas: 0 refineries = 0/min, enough for 0 factories');
    expect(p).toContain('SHORT');
  });

  it('lists only nodes in reach and only free cells as build options', () => {
    const { view, ids } = midGame();
    const p = buildProductionPrompt(view, directive({ buildHub: { cellX: 190, cellY: 60 } }));
    expect(p).toContain(`supplyDepot on node: #${ids.freeNode} B1`);
    expect(p).not.toContain(`#${ids.farNode} B`);
    expect(p).toContain(`refinery on geyser: #${ids.geyser} B1`);
    expect(p).toMatch(/barracks cell near hub: \[\d+,\d+\] \[\d+,\d+\]/);
    expect(p).toMatch(/commandCenter cell: X1 \[\d+,\d+\] \(1 nodes, 0 enemy nearby\)/);
  });

  it('shows the commander army goal with the shortfall', () => {
    const { view } = midGame();
    const p = buildProductionPrompt(view, directive({ armyGoal: { tank: 4, marine: 6 } }));
    expect(p).toContain('Army goal (commander): tank 1/4, marine 6/6 -> produce the shortfall first');
  });

  it('hides expansion sites on hold and offers turrets only when turtling or attacked', () => {
    const { view } = midGame();
    const hold = buildProductionPrompt(view, directive({ expansionPriority: 'hold' }));
    expect(hold).not.toContain('commandCenter cell');
    expect(hold).not.toContain('turret cell');
    const turtle = buildProductionPrompt(view, directive({ defensePosture: 'turtle' }));
    expect(turtle).toMatch(/turret cell: B1 \[\d+,\d+\]/);
  });

  it('has no per-worker lines, no enemy building list and no emoji', () => {
    const { view, ids } = midGame();
    const p = buildProductionPrompt(view, directive());
    expect(p).not.toMatch(/hp=\d+\/\d+/);
    expect(p).not.toContain(`#${ids.enemyTurret}`);
    expect(p).not.toMatch(/[\u{1F000}-\u{1FFFF}⚠]/u);
  });

  it('falls back to a default plan line before the first directive', () => {
    expect(buildProductionPrompt(makeView(), DEFAULT_DIRECTIVE)).toContain('Directive: none yet');
  });
});

describe('buildCommanderPrompt', () => {
  it('compares armies by value and summarises bases with target ids', () => {
    const { view, ids } = midGame();
    const p = buildCommanderPrompt(view, { history: [] });
    expect(p).toContain('Time 02:00 | bank 640M 90G | net income/min +412M +0G');
    expect(p).toContain('Army value (M+G cost): mine 650 vs enemy 200 (3.25x)');
    expect(p).toContain(`B1 CC#${ids.cc} (207,17): 2 barracks, 2 factory, 0 turret | safe`);
    expect(p).toContain(`E1 CC#${ids.enemyCC} (17,207) hp 1500/1500 | turret #${ids.enemyTurret}`);
    expect(p).toContain('gas sustains only 0 of 2 factories on tanks');
    expect(p).toContain('Current directive: none yet');
  });

  it('marks a base under attack', () => {
    const { view } = midGame();
    const raid = unit('marine', 210, 20, { team: 'player' });
    const p = buildCommanderPrompt(
      { ...view, visibleEnemies: [...view.visibleEnemies, raid] },
      { history: [] },
    );
    expect(p).toContain('UNDER ATTACK: 1 enemy within 18 cells');
  });

  it('shows the current directive with progress, collapsing repeats in history', () => {
    const { view, ids } = midGame();
    const older = directive({ setAtTick: 200, productionFocus: 'worker_first' });
    const repeat = directive({
      setAtTick: 1200,
      armyTarget: { type: 'attack', targetId: ids.enemyCC },
      notes: 'finish forward CC',
    });
    const current = { ...repeat, setAtTick: 2000 };
    const p = buildCommanderPrompt(view, {
      history: [older, repeat, current],
      feedback: ['harass dropped: #5 is not a living enemy'],
    });
    expect(p).toContain(`Current directive (set 00:20 ago): attack #${ids.enemyCC} | focus balanced`);
    expect(p).toContain('note: finish forward CC');
    expect(p).toContain('progress: 0/7 of my army within 15 cells of the target; target hp 1500/1500');
    expect(p).toContain('Earlier: 01:50 ago: idle | focus worker_first');
    expect(p.match(/attack #/g)).toHaveLength(1);
    expect(p).toContain('Rejected last call');
  });

  it('says so when the attack target is gone', () => {
    const { view } = midGame();
    const p = buildCommanderPrompt(view, {
      history: [directive({ armyTarget: { type: 'attack', targetId: 99999 } })],
    });
    expect(p).toContain('the attack target is destroyed');
  });

  it('stays compact: no minimap, no per-building hp lines', () => {
    const { view } = midGame();
    const p = buildCommanderPrompt(view, { history: [] });
    expect(p).not.toContain('Minimap');
    expect(p.split('\n').length).toBeLessThan(25);
  });
});

describe('buildCombatPrompt', () => {
  it('describes squads, not units, and returns the membership it showed', () => {
    const { view } = midGame();
    const { text, squads } = buildCombatPrompt(view, directive());
    expect(text).toContain('attack range in cells: marine 10, tank 14, tank-light 8, enemy turret 12');
    expect(text).toContain('A: 6 marine, 1 tank at (183,50) hp 100% | idle');
    expect(text).toContain('a: 4 marine at (42,180)');
    expect(text).toContain('Enemy turrets: (32,197)');
    expect(squads).toHaveLength(1);
    expect(squads[0].unitIds).toHaveLength(7);
    expect(text).not.toMatch(/id=\d+/);
  });

  it('resolves an attack order to a cell and reports staging progress with a verdict', () => {
    const { view, ids } = midGame();
    const d = directive({
      armyTarget: { type: 'attack', targetId: ids.enemyCC },
      stagingPos: { x: 183 * CELL_PX, y: 50 * CELL_PX },
      harassTarget: { type: 'id', targetId: ids.enemyTurret },
    });
    const { text } = buildCombatPrompt(view, d);
    expect(text).toContain(`Orders: ATTACK commandCenter #${ids.enemyCC} at (17,207), hp 1500/1500`);
    expect(text).toContain('staging (183,50): 7/7 gathered (100%) -> gathered');
    expect(text).toContain('-> GO: the push is released');
    expect(text).toContain('harass: the engine will detach a few fast units when it can');
  });

  it('holds the push while the army goal or staging is unmet, unless already released', () => {
    const { view, ids } = midGame();
    const d = directive({
      armyTarget: { type: 'attack', targetId: ids.enemyCC },
      armyGoal: { tank: 4, marine: 6 },
      stagingPos: { x: 100 * CELL_PX, y: 100 * CELL_PX },
    });
    const held = buildCombatPrompt(view, d).text;
    expect(held).toContain('army goal: tank 1/4, marine 6/6 -> NOT met');
    expect(held).toContain('staging (100,100): 0/7 gathered (0%) -> NOT gathered');
    expect(held).toContain('-> HOLD: gather at (100,100)');
    const released = buildCombatPrompt(view, d, { pushReleased: true }).text;
    expect(released).toContain('-> GO: the push is released');
  });

  it('hides the harass detachment from the squad list and reports it once', () => {
    const { view } = midGame();
    const marines = view.myEntities.filter((e) => e.kind === 'marine');
    const harassIds = new Set(marines.slice(0, 3).map((m) => m.id));
    const { text, squads } = buildCombatPrompt(
      view,
      directive({ harassTarget: { type: 'pos', pos: { x: 500, y: 500 } } }),
      { harassIds },
    );
    expect(squads[0].unitIds).toHaveLength(4);
    expect(text).toContain('harass: the engine runs a detachment of 3 near');
  });

  it('tells combat when the target died and when no directive exists', () => {
    const { view } = midGame();
    const gone = buildCombatPrompt(view, directive({ armyTarget: { type: 'attack', targetId: 99999 } }));
    expect(gone.text).toContain('target destroyed, hold until new orders');
    expect(buildCombatPrompt(view, DEFAULT_DIRECTIVE).text).toContain('Orders: none yet');
  });

  it('shows where a moving squad is headed and how far it has to go', () => {
    const target = { x: 100 * CELL_PX + 8, y: 100 * CELL_PX + 8 };
    const marching = Array.from({ length: 3 }, (_, i) =>
      unit('marine', 60 + i, 60, { commandType: 'attackMove', commandTarget: target }),
    );
    const { text } = buildCombatPrompt(makeView({ myEntities: marching }), directive());
    expect(text).toContain('moving to (100,100), 40 cells left');
  });

  it('prompt size does not grow with army size', () => {
    const small = Array.from({ length: 10 }, (_, i) => unit('marine', 50 + (i % 5), 50 + Math.floor(i / 5)));
    const large = Array.from({ length: 400 }, (_, i) => unit('marine', 50 + (i % 20), 50 + Math.floor(i / 20)));
    const a = buildCombatPrompt(makeView({ myEntities: small }), directive()).text.length;
    const b = buildCombatPrompt(makeView({ myEntities: large }), directive()).text.length;
    expect(b - a).toBeLessThan(40);
  });
});
