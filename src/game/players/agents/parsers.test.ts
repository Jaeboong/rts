import { beforeEach, describe, expect, it } from 'vitest';

import { buildSquads } from '../prompts/squads';
import {
  CELL_PX,
  building,
  makeView,
  probeFor,
  resetIds,
  unit,
} from '../prompts/test-fixtures';

import { parseCombatReply } from './combat-parser';
import { parseDirective } from './directive-parser';
import { extractJson } from './json-extract';
import { parseProductionReply } from './production-parser';

beforeEach(() => resetIds());

describe('extractJson', () => {
  it('parses bare JSON, fenced JSON, and JSON with prose around it', () => {
    expect(extractJson('[1]')).toEqual({ ok: true, value: [1] });
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ ok: true, value: { a: 1 } });
    expect(extractJson('Here you go: [{"a":"]"}] done')).toEqual({
      ok: true,
      value: [{ a: ']' }],
    });
  });

  it('reports empty, missing and truncated JSON instead of throwing', () => {
    expect(extractJson('  ')).toEqual({ ok: false, reason: 'empty reply' });
    expect(extractJson('no json here').ok).toBe(false);
    expect(extractJson('[{"a":1}').ok).toBe(false);
  });
});

describe('parseProductionReply', () => {
  it('spreads a produce count over producers, shortest queue first, up to the cap', () => {
    const a = building('barracks', 10, 10, { queueLength: 2 });
    const b = building('barracks', 30, 10, { queueLength: 0 });
    const view = makeView({ myEntities: [a, b], resources: { minerals: 1000, gas: 0 } });
    const r = parseProductionReply('[{"type":"produce","unit":"marine","count":6}]', view);
    const targets = r.commands.map((c) => (c.type === 'produce' ? c.buildingId : -1));
    expect(targets).toEqual([b.id, b.id, a.id, b.id]);
    expect(r.feedback).toEqual([]);
    const full = makeView({
      myEntities: [building('barracks', 50, 10, { queueLength: 3 })],
      resources: { minerals: 1000, gas: 0 },
    });
    expect(parseProductionReply('[{"type":"produce","unit":"marine","count":2}]', full).feedback).toEqual([
      'produce marine x2: queued 0, every barracks queue is full (max 3)',
    ]);
  });

  it('stops producing when the bank runs out and says which resource', () => {
    const f = building('factory', 10, 10);
    const view = makeView({ myEntities: [f], resources: { minerals: 600, gas: 100 } });
    const r = parseProductionReply('[{"type":"produce","unit":"tank","count":2}]', view);
    expect(r.commands).toHaveLength(1);
    expect(r.feedback[0]).toContain('not enough gas');
  });

  it('builds a depot by node id and picks the nearest free worker', () => {
    const node = building('mineralNode', 50, 50, { team: 'neutral' });
    const busy = unit('worker', 51, 51, { commandType: 'build' });
    const near = unit('worker', 55, 50, { commandType: 'gather' });
    const far = unit('worker', 120, 50, { commandType: 'gather' });
    const view = makeView({ myEntities: [busy, near, far], visibleResources: [node] });
    const r = parseProductionReply(
      `[{"type":"build","building":"supplyDepot","nodeId":${node.id}}]`,
      view,
    );
    expect(r.commands).toEqual([
      { type: 'build', workerId: near.id, building: 'supplyDepot', cellX: 50, cellY: 50 },
    ]);
  });

  it('rejects a blocked cell, an unaffordable building and a wrong node kind with reasons', () => {
    const w1 = unit('worker', 10, 10);
    const geyser = building('gasGeyser', 80, 80, { team: 'neutral' });
    const view = makeView({
      myEntities: [w1],
      visibleResources: [geyser],
      resources: { minerals: 200, gas: 0 },
      isFootprintFree: probeFor([[40, 40, 15, 15]]),
    });
    const r = parseProductionReply(
      JSON.stringify([
        { type: 'build', building: 'barracks', cell: [42, 42] },
        { type: 'build', building: 'factory', cell: [100, 100] },
        { type: 'build', building: 'supplyDepot', nodeId: geyser.id },
      ]),
      view,
    );
    expect(r.commands).toEqual([]);
    expect(r.feedback).toHaveLength(3);
    expect(r.feedback[0]).toContain('blocked');
    expect(r.feedback[1]).toContain('cannot afford');
    expect(r.feedback[2]).toContain('is not a mineralNode');
  });

  it('converts a rally cell to the pixel centre and refuses army commands', () => {
    const rax = building('barracks', 10, 10);
    const view = makeView({ myEntities: [rax] });
    const r = parseProductionReply(
      JSON.stringify([
        { type: 'setRally', buildingId: rax.id, cell: [20, 30] },
        { type: 'attackMove', unitIds: [1], target: { x: 1, y: 1 } },
      ]),
      view,
    );
    expect(r.commands).toEqual([
      { type: 'setRally', buildingId: rax.id, pos: { x: 20 * CELL_PX + 8, y: 30 * CELL_PX + 8 } },
    ]);
    expect(r.feedback[0]).toContain('production cannot move units');
  });

  it('flags a non-array reply as a parse error', () => {
    const r = parseProductionReply('I think we should build', makeView());
    expect(r.parseError).toBeDefined();
    expect(r.commands).toEqual([]);
  });
});

describe('parseCombatReply', () => {
  function setup() {
    const marines = Array.from({ length: 4 }, (_, i) => unit('marine', 100 + i, 100));
    const lights = Array.from({ length: 3 }, (_, i) => unit('tank-light', 200 + i, 40));
    const cc = building('commandCenter', 190, 20);
    const view = makeView({ myEntities: [...marines, ...lights, cc] });
    const squads = buildSquads([...marines, ...lights], [], CELL_PX, 'ABCDEFGH');
    return { marines, lights, cc, view, squads };
  }

  it('expands a squad order into one attackMove at the cell centre', () => {
    const { marines, view, squads } = setup();
    const r = parseCombatReply('[{"squad":"A","to":[117,225]}]', view, squads);
    expect(r.commands).toEqual([
      {
        type: 'attackMove',
        unitIds: marines.map((m) => m.id),
        target: { x: 117 * CELL_PX + 8, y: 225 * CELL_PX + 8 },
      },
    ]);
  });

  it('joins another squad, selects by kind and count, and arms retreat for harass', () => {
    const { lights, view, squads } = setup();
    const r = parseCombatReply(
      JSON.stringify([
        { squad: 'B', to: 'A' },
        { squad: 'B', kind: 'tank-light', count: 2, to: [30, 200], harass: true },
      ]),
      view,
      squads,
    );
    expect(r.commands).toHaveLength(2);
    const [join, harass] = r.commands;
    expect(join.type === 'attackMove' && join.target).toEqual({
      x: squads[0].center.cellX * CELL_PX + 8,
      y: squads[0].center.cellY * CELL_PX + 8,
    });
    expect(harass.type === 'attackMove' && harass.unitIds).toEqual([lights[0].id, lights[1].id]);
    expect(harass.type === 'attackMove' && harass.retreat?.hpPct).toBe(0.4);
  });

  it('drops units that died since the prompt and reports unknown squads and bad cells', () => {
    const { marines, view, squads } = setup();
    const later = makeView({ myEntities: view.myEntities.filter((e) => e.id !== marines[0].id) });
    const r = parseCombatReply(
      JSON.stringify([
        { squad: 'A', to: [10, 10] },
        { squad: 'Z', to: [10, 10] },
        { squad: 'B', to: [999, 10] },
      ]),
      later,
      squads,
    );
    expect(r.commands).toHaveLength(1);
    expect(r.commands[0].type === 'attackMove' && r.commands[0].unitIds).toEqual(
      marines.slice(1).map((m) => m.id),
    );
    expect(r.feedback).toHaveLength(2);
    expect(r.feedback[0]).toContain('does not exist');
    expect(r.feedback[1]).toContain('outside');
  });
});

describe('parseDirective — cell forms and live validation', () => {
  const base = {
    expansionPriority: 'soon',
    productionFocus: 'balanced',
    defensePosture: 'neutral',
  };

  it('accepts cell coordinates and stores pixel centres', () => {
    const r = parseDirective(
      JSON.stringify({
        ...base,
        armyTarget: { type: 'attackMove', cell: [18, 214] },
        buildHub: [140, 65],
        stagingCell: [60, 80],
        harass: { cell: [10, 20] },
      }),
      7,
    );
    expect(r.directive?.armyTarget).toEqual({ type: 'attackMove', pos: { x: 296, y: 3432 } });
    expect(r.directive?.buildHub).toEqual({ cellX: 140, cellY: 65 });
    expect(r.directive?.stagingPos).toEqual({ x: 968, y: 1288 });
    expect(r.directive?.harassTarget).toEqual({ type: 'pos', pos: { x: 168, y: 328 } });
    expect(r.warnings).toEqual([]);
  });

  it('rejects an attack on an id that is not a living enemy when a view is given', () => {
    const enemy = building('commandCenter', 10, 200, { team: 'player' });
    const view = makeView({ visibleEnemies: [enemy] });
    const bad = parseDirective(
      JSON.stringify({ ...base, armyTarget: { type: 'attack', targetId: 9999 } }),
      0,
      view,
    );
    expect(bad.directive).toBeNull();
    expect(bad.reason).toContain('not a living enemy');
    const good = parseDirective(
      JSON.stringify({ ...base, armyTarget: { type: 'attack', targetId: enemy.id } }),
      0,
      view,
    );
    expect(good.directive?.armyTarget).toEqual({ type: 'attack', targetId: enemy.id });
  });

  it('overrides tank_push when no refinery runs, and warns', () => {
    const view = makeView({ myEntities: [building('factory', 10, 10)] });
    const r = parseDirective(
      JSON.stringify({ ...base, productionFocus: 'tank_push', armyTarget: { type: 'idle' } }),
      0,
      view,
    );
    expect(r.directive?.productionFocus).toBe('balanced');
    expect(r.warnings[0]).toContain('tank_push changed to balanced');
  });

  it('keeps tank_push when a refinery is running', () => {
    const view = makeView({
      myEntities: [building('factory', 10, 10), building('refinery', 30, 10)],
    });
    const r = parseDirective(
      JSON.stringify({ ...base, productionFocus: 'tank_push', armyTarget: { type: 'idle' } }),
      0,
      view,
    );
    expect(r.directive?.productionFocus).toBe('tank_push');
  });

  it('caps notes at 80 characters and warns about dropped optional fields', () => {
    const r = parseDirective(
      JSON.stringify({
        ...base,
        armyTarget: { type: 'idle' },
        notes: 'x'.repeat(200),
        buildHub: [999, 1],
        harass: { targetId: 5, cell: [1, 1] },
      }),
      0,
    );
    expect(r.directive?.notes).toHaveLength(80);
    expect(r.directive?.buildHub).toBeUndefined();
    expect(r.warnings).toHaveLength(2);
  });
});
