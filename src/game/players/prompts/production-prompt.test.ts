import { describe, expect, it } from 'vitest';

import { DEFAULT_DIRECTIVE } from '../agents/types';
import type { PromptContext } from '../prompt';
import type { GameView, ViewEntity } from '../types';

import { buildProductionPrompt } from './production-prompt';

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
    hp: 100,
    maxHp: 100,
    cellX,
    cellY,
    ...extra,
  };
}

const EMPTY_CTX: PromptContext = {};

describe('buildProductionPrompt — Phase 68-C idle production callout', () => {
  it('lists every non-underConstruction CC/barracks/factory without a command', () => {
    const view = makeView({
      myEntities: [
        entity(42, 'commandCenter', 18, 18),
        entity(84, 'factory', 30, 30),
        entity(120, 'barracks', 50, 50),
      ],
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('Idle production NOW (3):');
    expect(out).toContain('commandCenter#42');
    expect(out).toContain('factory#84');
    expect(out).toContain('barracks#120');
    expect(out).toContain('You MUST emit `produce`');
  });

  it('skips under-construction producers', () => {
    const view = makeView({
      myEntities: [
        entity(42, 'factory', 30, 30, 'enemy', { underConstruction: true }),
        entity(84, 'factory', 50, 50),
      ],
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('Idle production NOW (1):');
    expect(out).toContain('factory#84');
    expect(out).not.toContain('factory#42');
  });

  it('skips producers that already have a command (commandType set)', () => {
    const view = makeView({
      myEntities: [
        entity(42, 'commandCenter', 18, 18, 'enemy', { commandType: 'produce' }),
        entity(84, 'factory', 50, 50),
      ],
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('Idle production NOW (1):');
    expect(out).toContain('factory#84');
    expect(out).not.toContain('commandCenter#42');
  });

  it('omits the section entirely when there are no idle producers', () => {
    const view = makeView({
      myEntities: [
        entity(42, 'factory', 30, 30, 'enemy', { underConstruction: true }),
      ],
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).not.toContain('Idle production NOW');
  });
});

describe('buildProductionPrompt — Phase 68-C uncovered geysers callout', () => {
  it('lists uncovered geysers within ≤20 cells of an own CC with kind#id at coords + near CC#Y', () => {
    const view = makeView({
      myEntities: [entity(42, 'commandCenter', 18, 18)],
      visibleResources: [
        entity(88, 'gasGeyser', 20, 20, 'neutral'),
        entity(104, 'gasGeyser', 30, 30, 'neutral'),
      ],
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('Uncovered geysers within reach (2):');
    expect(out).toContain('gasGeyser#88 at (20,20) near CC#42');
    expect(out).toContain('gasGeyser#104 at (30,30) near CC#42');
    expect(out).toContain('Cost: 100 minerals each.');
  });

  it('filters out geysers >20 cells from any CC (out of reach)', () => {
    const view = makeView({
      myEntities: [entity(42, 'commandCenter', 18, 18)],
      visibleResources: [
        entity(88, 'gasGeyser', 20, 20, 'neutral'), // ~2 cells → in reach
        entity(104, 'gasGeyser', 200, 200, 'neutral'), // ~180 cells → out of reach
      ],
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('Uncovered geysers within reach (1):');
    expect(out).toContain('gasGeyser#88');
    expect(out).not.toContain('gasGeyser#104');
  });

  it('filters out geysers already covered by an own refinery', () => {
    const view = makeView({
      myEntities: [
        entity(42, 'commandCenter', 18, 18),
        entity(50, 'refinery', 20, 20),
      ],
      visibleResources: [entity(88, 'gasGeyser', 20, 20, 'neutral')],
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).not.toContain('Uncovered geysers within reach');
  });

  it('omits the section entirely when no own CC exists', () => {
    const view = makeView({
      myEntities: [],
      visibleResources: [entity(88, 'gasGeyser', 20, 20, 'neutral')],
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).not.toContain('Uncovered geysers within reach');
  });

  it('annotates with the NEAREST CC when multiple CCs in range', () => {
    const view = makeView({
      myEntities: [
        entity(42, 'commandCenter', 18, 18),
        entity(180, 'commandCenter', 35, 35),
      ],
      visibleResources: [entity(88, 'gasGeyser', 30, 30, 'neutral')],
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('gasGeyser#88 at (30,30) near CC#180');
  });
});

describe('buildProductionPrompt — Phase 68-D Workers/Saturation line', () => {
  it('shows OVER-SATURATED when workers > depots × 6', () => {
    const myEntities: ReturnType<typeof entity>[] = [];
    // 5 supplyDepots → saturation 30. 40 workers → over-saturated.
    for (let i = 0; i < 5; i++) myEntities.push(entity(100 + i, 'supplyDepot', 10 + i, 10, 'enemy'));
    for (let i = 0; i < 40; i++) myEntities.push(entity(200 + i, 'worker', 18 + (i % 4), 18, 'enemy'));
    const view = makeView({ myEntities });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('Workers: 40 / Saturation: 30 (5 depots × 6)');
    expect(out).toContain('OVER-SATURATED');
    expect(out).toContain('build supplyDepot before producing more workers');
  });

  it('shows "room for more" when workers ≤ saturation', () => {
    const myEntities: ReturnType<typeof entity>[] = [];
    for (let i = 0; i < 5; i++) myEntities.push(entity(100 + i, 'supplyDepot', 10 + i, 10, 'enemy'));
    for (let i = 0; i < 8; i++) myEntities.push(entity(200 + i, 'worker', 18 + (i % 4), 18, 'enemy'));
    const view = makeView({ myEntities });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('Workers: 8 / Saturation: 30 (5 depots × 6)');
    expect(out).toContain('room for more');
    expect(out).not.toContain('OVER-SATURATED');
  });

  it('shows "no depots" message when there are zero depots and any workers', () => {
    const myEntities = [
      entity(200, 'worker', 18, 18, 'enemy'),
      entity(201, 'worker', 19, 18, 'enemy'),
      entity(202, 'worker', 20, 18, 'enemy'),
      entity(203, 'worker', 21, 18, 'enemy'),
      entity(204, 'worker', 22, 18, 'enemy'),
    ];
    const view = makeView({ myEntities });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('Workers: 5 / Saturation: 0 (no depots)');
    expect(out).toContain('STOP producing workers');
    expect(out).toContain('build supplyDepot first');
  });

  it('skips under-construction depots when computing saturation', () => {
    const myEntities = [
      entity(100, 'supplyDepot', 10, 10, 'enemy', { underConstruction: true }),
      entity(101, 'supplyDepot', 15, 10, 'enemy'),
    ];
    const view = makeView({ myEntities });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    // 1 built depot → saturation 6, 0 workers → "room for more".
    expect(out).toContain('Saturation: 6 (1 depots × 6)');
  });
});

describe('buildProductionPrompt — Phase 68-D Income line', () => {
  it('emits "Income (last 10s, /min):" with rounded mineral and gas values', () => {
    const view = makeView({
      resources: { minerals: 1300, gas: 800 },
      income: { minerals: 124.7, gas: 240.3 },
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('Income (last 10s, /min): minerals=125, gas=240');
  });

  it('omits the gas-CRITICAL suffix when income is healthy', () => {
    const view = makeView({
      income: { minerals: 100, gas: 240 },
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).not.toContain('CRITICAL');
    expect(out).not.toContain('build refinery!');
  });

  it('emits CRITICAL gas warning when gas < 30 AND own factories ≥ 1', () => {
    const myEntities = [entity(50, 'factory', 30, 30, 'enemy')];
    const view = makeView({
      myEntities,
      income: { minerals: 100, gas: 5 },
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('CRITICAL: gas=5 starves 1 factories');
  });
});

describe('buildProductionPrompt — Phase 68-D refinery ratio line', () => {
  it('shows UNDER-PROVISIONED when refineries < ceil(factories × 1.7)', () => {
    const myEntities: ReturnType<typeof entity>[] = [];
    for (let i = 0; i < 8; i++) myEntities.push(entity(100 + i, 'factory', 20 + i * 2, 20, 'enemy'));
    myEntities.push(entity(200, 'refinery', 40, 20, 'enemy'));
    const view = makeView({ myEntities });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('Refineries: 1 / 14 needed for 8 factories (ratio 1.7×)');
    expect(out).toContain('UNDER-PROVISIONED');
  });

  it('shows "provisioned" when refineries == ceil(factories × 1.7)', () => {
    const myEntities: ReturnType<typeof entity>[] = [];
    for (let i = 0; i < 4; i++) myEntities.push(entity(100 + i, 'factory', 20 + i * 2, 20, 'enemy'));
    // 4 factories × 1.7 = 6.8 → ceil = 7
    for (let i = 0; i < 7; i++) myEntities.push(entity(200 + i, 'refinery', 40 + i, 30, 'enemy'));
    const view = makeView({ myEntities });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('Refineries: 7 / 7');
    expect(out).toContain('provisioned');
    expect(out).not.toContain('UNDER-PROVISIONED');
    expect(out).not.toContain('surplus');
  });

  it('shows "surplus" when refineries > ceil(factories × 1.7)', () => {
    const myEntities: ReturnType<typeof entity>[] = [];
    for (let i = 0; i < 1; i++) myEntities.push(entity(100 + i, 'factory', 20 + i * 2, 20, 'enemy'));
    for (let i = 0; i < 5; i++) myEntities.push(entity(200 + i, 'refinery', 40 + i, 30, 'enemy'));
    const view = makeView({ myEntities });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    // 1 factory × 1.7 = 1.7 → ceil = 2. 5 refineries > 2.
    expect(out).toContain('Refineries: 5 / 2');
    expect(out).toContain('surplus');
  });

  it('omits the line entirely when factories=0', () => {
    const myEntities = [entity(100, 'barracks', 30, 30, 'enemy')];
    const view = makeView({ myEntities });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).not.toContain('Refineries:');
    expect(out).not.toContain('needed for');
  });

  it('skips under-construction factories AND refineries from the ratio', () => {
    const myEntities = [
      entity(100, 'factory', 20, 20, 'enemy'),
      entity(101, 'factory', 30, 20, 'enemy', { underConstruction: true }),
      entity(200, 'refinery', 40, 20, 'enemy'),
      entity(201, 'refinery', 50, 20, 'enemy', { underConstruction: true }),
    ];
    const view = makeView({ myEntities });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    // 1 built factory × 1.7 = 1.7 → ceil = 2. 1 built refinery → UNDER.
    expect(out).toContain('Refineries: 1 / 2 needed for 1 factories');
    expect(out).toContain('UNDER-PROVISIONED');
  });
});

describe('buildProductionPrompt — Phase 68-D end-to-end fixture', () => {
  it('40 workers + 5 depots + 8 factories + 1 refinery + gas income 240 surfaces all four warnings', () => {
    const myEntities: ReturnType<typeof entity>[] = [];
    // 5 depots, 8 factories, 1 refinery.
    for (let i = 0; i < 5; i++) myEntities.push(entity(100 + i, 'supplyDepot', 30 + i * 5, 10, 'enemy'));
    for (let i = 0; i < 8; i++) myEntities.push(entity(150 + i, 'factory', 50 + i * 5, 30, 'enemy'));
    myEntities.push(entity(160, 'refinery', 60, 50, 'enemy'));
    // 40 workers.
    for (let i = 0; i < 40; i++) myEntities.push(entity(200 + i, 'worker', 18 + (i % 4), 18, 'enemy'));
    const view = makeView({
      myEntities,
      income: { minerals: 120, gas: 240 },
    });
    const out = buildProductionPrompt(view, EMPTY_CTX, DEFAULT_DIRECTIVE);
    expect(out).toContain('OVER-SATURATED');
    expect(out).toContain('Income (last 10s, /min): minerals=120, gas=240');
    expect(out).toContain('Refineries: 1 / 14 needed');
    expect(out).toContain('UNDER-PROVISIONED');
  });
});
