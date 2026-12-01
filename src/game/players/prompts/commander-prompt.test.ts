import { describe, expect, it } from 'vitest';

import { buildCommanderPrompt } from './commander-prompt';
import type { Directive } from '../agents/types';
import type { PromptContext } from '../prompt';
import type { GameView, ViewEntity } from '../types';

function makeView(overrides: Partial<GameView> = {}): GameView {
  return {
    tick: 1000,
    resources: { minerals: 500, gas: 0 },
    myEntities: [],
    visibleEnemies: [],
    visibleResources: [],
    mapInfo: { w: 256, h: 256, cellPx: 16 },
    ...overrides,
  };
}

function entity(
  id: number,
  kind: string,
  cellX: number,
  cellY: number,
  team: 'enemy' | 'player' | 'neutral' = 'enemy',
  extra: Partial<ViewEntity> = {},
): ViewEntity {
  return {
    id,
    kind,
    team,
    pos: { x: cellX * 16, y: cellY * 16 },
    hp: 50,
    maxHp: 50,
    cellX,
    cellY,
    ...extra,
  };
}

const EMPTY_CTX: PromptContext = {};

describe('buildCommanderPrompt — Phase 68-A positional sections', () => {
  it('lists my buildings with id, kind, cell coords', () => {
    const view = makeView({
      myEntities: [
        entity(1, 'commandCenter', 18, 214, 'enemy'),
        entity(2, 'barracks', 22, 220, 'enemy'),
      ],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('My buildings (2):');
    expect(out).toContain('id=1 commandCenter at (18,214)');
    expect(out).toContain('id=2 barracks at (22,220)');
  });

  it('lists enemy buildings with id and cell coords for attack(targetId)', () => {
    const view = makeView({
      visibleEnemies: [
        entity(1, 'commandCenter', 18, 214, 'player'),
        entity(2, 'commandCenter', 110, 223, 'player'),
      ],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('Enemy buildings (2):');
    expect(out).toContain('id=1 commandCenter at (18,214)');
    expect(out).toContain('id=2 commandCenter at (110,223)');
  });

  it('flags underConstruction on building lines', () => {
    const view = makeView({
      myEntities: [
        entity(1, 'barracks', 50, 50, 'enemy', { underConstruction: true }),
      ],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('id=1 barracks at (50,50) hp=50/50 [underConstruction]');
  });

  it('emits per-kind military clusters with centroid + front', () => {
    const view = makeView({
      myEntities: [
        entity(10, 'marine', 200, 30, 'enemy'),
        entity(11, 'marine', 220, 30, 'enemy'),
        entity(12, 'marine', 230, 35, 'enemy'),
        entity(13, 'tank', 200, 40, 'enemy'),
      ],
      visibleEnemies: [
        entity(50, 'marine', 18, 214, 'player'),
        entity(51, 'marine', 22, 220, 'player'),
      ],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('Marine cluster:');
    expect(out).toContain('Marine cluster: 3 units, centroid cell(217,32)');
    expect(out).toMatch(/Marine cluster:.*front cell\(\d+,\d+\)/);
    expect(out).toContain('Tank cluster: 1 units');
  });

  it('omits front cell with helper line when no enemy military visible', () => {
    const view = makeView({
      myEntities: [entity(10, 'marine', 200, 30, 'enemy')],
      visibleEnemies: [],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('Marine cluster: 1 units, centroid cell(200,30) (no enemy military visible)');
    expect(out).toContain('(no enemy military visible — front cells omitted)');
  });

  it('reports enemy military clusters separately from enemy dummies', () => {
    const view = makeView({
      myEntities: [entity(1, 'marine', 100, 100, 'enemy')],
      visibleEnemies: [
        entity(50, 'marine', 200, 200, 'player'),
        entity(51, 'marine', 210, 210, 'player'),
        entity(60, 'enemyDummy', 50, 50, 'player'),
      ],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('Enemy military:');
    expect(out).toContain('Marine cluster: 2 units');
    expect(out).toContain('enemyDummy count=1');
  });

  it('lists only UNCLAIMED mineral nodes for expansion guidance', () => {
    // mineralNode 200 colocated with our supplyDepot at (40,40) → claimed.
    // mineralNode 201 at (90,90) has no depot → unclaimed.
    const view = makeView({
      myEntities: [entity(100, 'supplyDepot', 40, 40, 'enemy')],
      visibleResources: [
        entity(200, 'mineralNode', 40, 40, 'neutral'),
        entity(201, 'mineralNode', 90, 90, 'neutral'),
      ],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('Mineral nodes (positions for expansion):');
    expect(out).toContain('mineralNode at (90,90) [unclaimed]');
    expect(out).not.toContain('mineralNode at (40,40)');
  });

  it('renders a 32x16 minimap with expected dimensions and legend header', () => {
    const view = makeView({
      myEntities: [entity(1, 'worker', 0, 0, 'enemy')],
      visibleEnemies: [entity(2, 'marine', 255, 255, 'player')],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain(
      'Minimap 32x16 (M=mine, E=enemy, R=resource, .=empty):',
    );
  });

  it('section ordering: counts/posture → buildings → military → minerals → minimap', () => {
    const view = makeView({
      myEntities: [
        entity(1, 'commandCenter', 18, 18, 'enemy'),
        entity(2, 'marine', 50, 50, 'enemy'),
      ],
      visibleEnemies: [
        entity(50, 'commandCenter', 200, 200, 'player'),
        entity(51, 'marine', 180, 180, 'player'),
      ],
      visibleResources: [entity(100, 'mineralNode', 90, 90, 'neutral')],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    const idxArmy = out.indexOf('Army:');
    const idxMyBuildings = out.indexOf('My buildings (');
    const idxEnemyBuildings = out.indexOf('Enemy buildings (');
    const idxMyMilitary = out.indexOf('My military:');
    const idxEnemyMilitary = out.indexOf('Enemy military:');
    const idxMinerals = out.indexOf('Mineral nodes (positions for expansion):');
    const idxMinimap = out.indexOf('Minimap 32x16');
    expect(idxArmy).toBeGreaterThan(0);
    expect(idxArmy).toBeLessThan(idxMyBuildings);
    expect(idxMyBuildings).toBeLessThan(idxEnemyBuildings);
    expect(idxEnemyBuildings).toBeLessThan(idxMyMilitary);
    expect(idxMyMilitary).toBeLessThan(idxEnemyMilitary);
    expect(idxEnemyMilitary).toBeLessThan(idxMinerals);
    expect(idxMinerals).toBeLessThan(idxMinimap);
  });

  it('preserves the existing aggregate count lines (back-compat)', () => {
    const view = makeView({
      myEntities: [
        entity(1, 'worker', 0, 0, 'enemy'),
        entity(2, 'commandCenter', 5, 5, 'enemy'),
      ],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toMatch(/Economy: workers=1, CCs=1/);
    expect(out).toMatch(/Visible enemies:/);
  });

  it('still emits the Reply Directive instruction trailer', () => {
    const out = buildCommanderPrompt(makeView(), EMPTY_CTX, []);
    expect(out).toContain('Reply with a single Directive JSON object');
    expect(out).toContain('expansionPriority');
  });

  it('shows past directive history when supplied', () => {
    const directive: Directive = {
      armyTarget: { type: 'attackMove', pos: { x: 624, y: 1072 } },
      expansionPriority: 'soon',
      productionFocus: 'marine_mass',
      defensePosture: 'aggressive',
      setAtTick: 500,
    };
    const out = buildCommanderPrompt(makeView(), EMPTY_CTX, [directive]);
    expect(out).toContain('--- Your last 1 directives ---');
    expect(out).toContain('@tick 500');
    expect(out).toContain('attackMove(624,1072)');
  });

  it('produces empty-but-valid output for a blank view', () => {
    const out = buildCommanderPrompt(makeView(), EMPTY_CTX, []);
    expect(out).toContain('My buildings (0):');
    expect(out).toContain('Enemy buildings (0):');
    expect(out).toContain('My military:');
    expect(out).toContain('- (no military)');
    expect(out).toContain('Enemy military:');
    expect(out).toContain('- (no enemy military visible)');
    expect(out).toContain('- (none — all visible nodes are claimed)');
  });
});

describe('buildCommanderPrompt — Phase 68-C income visibility', () => {
  it('emits the Income line with zero defaults when view.income is missing', () => {
    const out = buildCommanderPrompt(makeView(), EMPTY_CTX, []);
    expect(out).toContain('Income (last 10s, /min): minerals=0, gas=0');
  });

  it('formats positive income without a warning when gas is healthy', () => {
    const view = makeView({ income: { minerals: 600, gas: 90 } });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('Income (last 10s, /min): minerals=600, gas=90');
    expect(out).not.toContain('CRITICAL');
    expect(out).not.toContain('build refinery!');
  });

  it('emits the soft "build refinery!" warning when gas<30 and no factories', () => {
    const view = makeView({ income: { minerals: 400, gas: 5 } });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('Income (last 10s, /min): minerals=400, gas=5');
    expect(out).toContain('build refinery!');
  });

  it('escalates to CRITICAL when gas<30 AND own factories ≥1', () => {
    const view = makeView({
      income: { minerals: 400, gas: 5 },
      myEntities: [
        entity(1, 'factory', 50, 50, 'enemy'),
        entity(2, 'factory', 70, 70, 'enemy'),
      ],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('CRITICAL: gas=5 starves 2 factories — refinery URGENT');
  });

  it('does NOT count under-construction factories toward the CRITICAL escalation', () => {
    const view = makeView({
      income: { minerals: 400, gas: 5 },
      myEntities: [
        entity(1, 'factory', 50, 50, 'enemy', { underConstruction: true }),
      ],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('build refinery!');
    expect(out).not.toContain('CRITICAL');
  });

  it('reports negative minerals income (net spend) as a signed integer', () => {
    const view = makeView({ income: { minerals: -240, gas: 60 } });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('Income (last 10s, /min): minerals=-240, gas=60');
  });

  it('integration spot-check: 2 factories + 1 unclaimed gasGeyser + low gas income', () => {
    const view = makeView({
      income: { minerals: 100, gas: 5 },
      myEntities: [
        entity(1, 'commandCenter', 18, 18, 'enemy'),
        entity(10, 'factory', 30, 30, 'enemy'),
        entity(11, 'factory', 50, 30, 'enemy'),
      ],
      visibleResources: [
        entity(200, 'gasGeyser', 22, 22, 'neutral'),
      ],
    });
    const out = buildCommanderPrompt(view, EMPTY_CTX, []);
    expect(out).toContain('Income (last 10s, /min): minerals=100, gas=5');
    expect(out).toContain('CRITICAL: gas=5 starves 2 factories');
  });
});
