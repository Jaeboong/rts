import { describe, expect, it } from 'vitest';

import { formatBuildOrderPhase, inferBuildOrderPhase } from '../build-order-tracker';
import { summarizeState } from '../state-summary';
import type { GameView, ViewEntity } from '../types';

function ve(id: number, kind: string, partial: Partial<ViewEntity> = {}): ViewEntity {
  return {
    id,
    kind,
    team: 'enemy',
    pos: { x: 0, y: 0 },
    hp: 100,
    maxHp: 100,
    ...partial,
  };
}

function makeView(overrides: Partial<GameView> = {}): GameView {
  return {
    tick: 0,
    resources: { minerals: 0, gas: 0 },
    myEntities: [],
    visibleEnemies: [],
    visibleResources: [],
    mapInfo: { w: 128, h: 128, cellPx: 16 },
    ...overrides,
  };
}

function infer(view: GameView) {
  return inferBuildOrderPhase(view, summarizeState(view));
}

describe('inferBuildOrderPhase — branch coverage', () => {
  it('bootstrap when no commandCenter', () => {
    const view = makeView({
      myEntities: [ve(1, 'worker')],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('bootstrap');
    expect(p.rationale).toContain('no commandCenter');
  });

  it('early-econ when worker count below target', () => {
    const view = makeView({
      resources: { minerals: 50, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ve(2, 'worker', { commandType: 'gather' }),
      ],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('early-econ');
    // Phase 43: phrasing tightened to imperative "QUEUE ... workers".
    expect(p.nextGoal).toMatch(/workers/);
  });

  it('tech-up-barracks once 8 workers + 150M and no barracks', () => {
    const view = makeView({
      resources: { minerals: 200, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
      ],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('tech-up-barracks');
    expect(p.nextGoal).toContain('barracks');
  });

  it('does not tech up when minerals are too low', () => {
    const view = makeView({
      resources: { minerals: 50, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
      ],
    });
    const p = infer(view);
    expect(p.currentStep).not.toBe('tech-up-barracks');
  });

  it('army-build once a completed barracks exists and marines < 4', () => {
    const view = makeView({
      resources: { minerals: 50, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
        ve(50, 'barracks'), // not underConstruction
      ],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('army-build');
    expect(p.nextGoal).toMatch(/marines/);
  });

  it('still tech-up when barracks exists but is under construction', () => {
    const view = makeView({
      resources: { minerals: 50, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
        ve(50, 'barracks', { underConstruction: true }),
      ],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('tech-up-barracks');
    expect(p.rationale).toContain('under construction');
  });

  it('attack once marines >= 4', () => {
    const view = makeView({
      resources: { minerals: 50, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
        ve(50, 'barracks'),
        ...Array.from({ length: 4 }, (_, i) => ve(100 + i, 'marine')),
      ],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('attack');
  });

  it('Phase 45: defensivePosture=critical with comparable enemy force → defend (max production + engage)', () => {
    // 4 marines + 4 enemy marines, one near CC (5 cells) → critical AND
    // enemy*2 >= own (8 >= 4) → new defend branch fires regardless of having
    // crossed ATTACK_TRIGGER. Asserts §A2 wording.
    const view = makeView({
      resources: { minerals: 200, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter', { pos: { x: 0, y: 0 } }),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
        ve(50, 'barracks'),
        ...Array.from({ length: 4 }, (_, i) => ve(100 + i, 'marine')),
      ],
      visibleEnemies: [
        ve(99, 'marine', { team: 'player', pos: { x: 16 * 5, y: 0 } }),
        ve(98, 'marine', { team: 'player', pos: { x: 16 * 100, y: 0 } }),
        ve(97, 'marine', { team: 'player', pos: { x: 16 * 100, y: 0 } }),
        ve(96, 'marine', { team: 'player', pos: { x: 16 * 100, y: 0 } }),
      ],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('defend');
    expect(p.nextGoal).toMatch(/DEFEND/);
    expect(p.nextGoal).toMatch(/EVERY barracks/);
    expect(p.rationale).toMatch(/critical/);
  });

  it('Phase 45: defensivePosture=critical but small lone poke (own army >> enemy*2) → keep attacking', () => {
    // 5 marines vs 1 nearby enemy marine. Critical fires (proximity), but the
    // army-balance gate suppresses the defend override → fall through to attack.
    const view = makeView({
      resources: { minerals: 200, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter', { pos: { x: 0, y: 0 } }),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
        ve(50, 'barracks'),
        ...Array.from({ length: 5 }, (_, i) => ve(100 + i, 'marine')),
      ],
      visibleEnemies: [ve(99, 'marine', { team: 'player', pos: { x: 16 * 5, y: 0 } })],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('attack');
  });

  it('defend pre-empts everything when threats are close and army is small', () => {
    const view = makeView({
      resources: { minerals: 200, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter', { pos: { x: 0, y: 0 } }),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather', pos: { x: 0, y: 0 } })),
      ],
      visibleEnemies: [
        ve(99, 'marine', { team: 'player', pos: { x: 16 * 5, y: 0 } }), // 5 cells away
      ],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('defend');
  });

  it('does NOT defend when threats are far away (>18 cells)', () => {
    const view = makeView({
      resources: { minerals: 200, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter', { pos: { x: 0, y: 0 } }),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather', pos: { x: 0, y: 0 } })),
      ],
      visibleEnemies: [
        ve(99, 'marine', { team: 'player', pos: { x: 16 * 30, y: 0 } }),
      ],
    });
    const p = infer(view);
    expect(p.currentStep).not.toBe('defend');
  });

  it('does NOT defend when our army is already big enough to push back', () => {
    const view = makeView({
      resources: { minerals: 200, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter', { pos: { x: 0, y: 0 } }),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
        ve(50, 'barracks'),
        ...Array.from({ length: 5 }, (_, i) => ve(100 + i, 'marine')),
      ],
      visibleEnemies: [
        ve(99, 'marine', { team: 'player', pos: { x: 16 * 5, y: 0 } }),
      ],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('attack');
  });
});

describe('inferBuildOrderPhase — Phase 43 imperative phrasing', () => {
  it('early-econ: nextGoal is imperative ("QUEUE ... immediately") with deadline reference', () => {
    const view = makeView({
      resources: { minerals: 50, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ve(2, 'worker', { commandType: 'gather' }),
      ],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('early-econ');
    // Imperative tone: capitalized verb + "immediately" hint + tick deadline.
    expect(p.nextGoal).toMatch(/QUEUE/);
    expect(p.nextGoal).toMatch(/refinery/);
    expect(p.nextGoal).toMatch(/tick \d+/);
    expect(p.rationale).toMatch(/Spend|do not sit/);
  });

  it('tech-up-barracks: nextGoal commands BUILD now (not soft "consider")', () => {
    const view = makeView({
      resources: { minerals: 200, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
      ],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('tech-up-barracks');
    expect(p.nextGoal).toMatch(/BUILD barracks NOW/);
    expect(p.nextGoal).not.toMatch(/consider/i);
  });

  it('army-build: nextGoal demands queueing on every barracks', () => {
    const view = makeView({
      resources: { minerals: 50, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
        ve(50, 'barracks'),
      ],
    });
    const p = infer(view);
    expect(p.currentStep).toBe('army-build');
    expect(p.nextGoal).toMatch(/QUEUE/);
    expect(p.nextGoal).toMatch(/EVERY/);
  });
});

describe('formatBuildOrderPhase', () => {
  it('renders Step / Next goal / Rationale', () => {
    const text = formatBuildOrderPhase({
      currentStep: 'tech-up-barracks',
      nextGoal: 'build barracks',
      rationale: 'because',
    });
    expect(text).toContain('Step: tech-up-barracks');
    expect(text).toContain('Next goal: build barracks');
    expect(text).toContain('Rationale: because');
  });
});

describe('inferBuildOrderPhase — determinism', () => {
  it('same view → same phase', () => {
    const view = makeView({
      myEntities: [ve(1, 'commandCenter'), ve(2, 'worker')],
    });
    expect(infer(view)).toEqual(infer(view));
  });
});

describe('inferBuildOrderPhase — Phase 55 autonomous mode', () => {
  function inferAuto(view: GameView) {
    return inferBuildOrderPhase(view, summarizeState(view), 'autonomous');
  }

  it('autonomous + army=10 + econ ready → currentStep=strategic, "Destroy" present, no "attack"/"press"', () => {
    // No ready barracks → step 4 falls through; with army=10 the autonomous
    // path skips step 5 (attack) and reaches the strategic fallback. (Note:
    // minerals < BARRACKS_COST=150 so step 3 also doesn't fire.)
    const view = makeView({
      resources: { minerals: 50, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
        ...Array.from({ length: 10 }, (_, i) => ve(100 + i, 'marine')),
      ],
    });
    const p = inferAuto(view);
    expect(p.currentStep).toBe('strategic');
    expect(p.nextGoal).toContain('Destroy');
    // soft tone — no imperatives
    expect(p.nextGoal).not.toContain('attack');
    expect(p.nextGoal).not.toContain('press');
    expect(p.rationale).not.toContain('press the attack');
    expect(p.rationale).not.toContain('THIS call');
  });

  it('autonomous + army-build with marines<TARGET_MARINES → currentStep=army-build, no count gate phrasing', () => {
    const view = makeView({
      resources: { minerals: 50, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
        ve(50, 'barracks'),
        ve(100, 'marine'), // only 1 marine — directive would say "until army >= 4"
      ],
    });
    const p = inferAuto(view);
    expect(p.currentStep).toBe('army-build');
    expect(p.nextGoal).not.toContain('until army >=');
    expect(p.nextGoal).not.toMatch(/until army.*\d/);
    expect(p.nextGoal).not.toContain('QUEUE');
    expect(p.nextGoal).not.toContain('EVERY');
  });

  it('autonomous + defensivePosture critical → no DEFEND: / THIS call / queue marines on EVERY', () => {
    const view = makeView({
      resources: { minerals: 200, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter', { pos: { x: 0, y: 0 } }),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
        ve(50, 'barracks'),
        ...Array.from({ length: 4 }, (_, i) => ve(100 + i, 'marine')),
      ],
      visibleEnemies: [
        ve(99, 'marine', { team: 'player', pos: { x: 16 * 5, y: 0 } }),
        ve(98, 'marine', { team: 'player', pos: { x: 16 * 100, y: 0 } }),
        ve(97, 'marine', { team: 'player', pos: { x: 16 * 100, y: 0 } }),
        ve(96, 'marine', { team: 'player', pos: { x: 16 * 100, y: 0 } }),
      ],
    });
    const p = inferAuto(view);
    expect(p.currentStep).toBe('defend');
    expect(p.nextGoal).not.toContain('DEFEND:');
    expect(p.nextGoal).not.toContain('THIS call');
    expect(p.nextGoal).not.toContain('queue marines on EVERY');
    expect(p.nextGoal).toContain('You decide');
  });

  it('autonomous + tech-up-barracks softens "BUILD barracks NOW"', () => {
    const view = makeView({
      resources: { minerals: 200, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
      ],
    });
    const p = inferAuto(view);
    expect(p.currentStep).toBe('tech-up-barracks');
    expect(p.nextGoal).not.toContain('BUILD barracks NOW');
    expect(p.nextGoal).toContain('no barracks yet');
  });

  it('autonomous + early-econ softens "QUEUE 2+ workers immediately"', () => {
    const view = makeView({
      resources: { minerals: 50, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ve(2, 'worker', { commandType: 'gather' }),
      ],
    });
    const p = inferAuto(view);
    expect(p.currentStep).toBe('early-econ');
    expect(p.nextGoal).not.toContain('QUEUE 2+ workers');
    expect(p.nextGoal).toContain('worker count');
  });

  it('directive mode (default) regression: produces same imperatives as before', () => {
    // explicitly call with no mode — should match directive behavior
    const view = makeView({
      resources: { minerals: 50, gas: 0 },
      myEntities: [
        ve(1, 'commandCenter'),
        ...Array.from({ length: 8 }, (_, i) => ve(10 + i, 'worker', { commandType: 'gather' })),
        ve(50, 'barracks'),
        ...Array.from({ length: 10 }, (_, i) => ve(100 + i, 'marine')),
      ],
    });
    const p = inferBuildOrderPhase(view, summarizeState(view));
    expect(p.currentStep).toBe('attack');
    expect(p.rationale).toContain('press the attack');
  });
});
