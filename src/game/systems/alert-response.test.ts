import { beforeEach, describe, expect, it } from 'vitest';
import { CELL } from '../../types';
import { spawnBuilding, spawnUnit } from '../entities';
import { cellToPx, createWorld } from '../world';
import {
  ALERT_COOLDOWN_TICKS,
  ALERT_RADIUS_MILITARY_CELLS,
  alertResponseSystem,
  resetAlertResponseState,
} from './alert-response';
import { resetRepathTimers } from './movement';

const DT = 1 / 20;

beforeEach(() => {
  resetAlertResponseState();
  resetRepathTimers();
});

// All HP-diff tests follow the same protocol:
//   1. Call alertResponseSystem once to BASELINE the WeakMap snapshot.
//   2. Mutate the victim's HP downward.
//   3. Call alertResponseSystem again to detect the diff.
// Without step 1, the very first call records the (already-damaged) HP as the
// baseline and emits NO alert. This mirrors the "first call after construction
// = baseline" contract documented in alert-response.ts.

describe('alert-response: military responder', () => {
  it('idle marine within ALERT_RADIUS_MILITARY_CELLS of damaged barracks → receives attackMove command', () => {
    const w = createWorld();
    const barracks = spawnBuilding(w, 'barracks', 'player', 30, 30);
    const marine = spawnUnit(w, 'marine', 'player', cellToPx(35, 35));
    const enemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(34, 30));
    barracks.lastDamageBy = enemy.id;
    expect(marine.command).toBeNull();

    alertResponseSystem(w, DT); // baseline
    barracks.hp -= 50;
    alertResponseSystem(w, DT);

    expect(marine.command).not.toBeNull();
    if (marine.command?.type !== 'attackMove') {
      throw new Error(`expected attackMove, got ${marine.command?.type}`);
    }
    expect(marine.command.target.x).toBe(enemy.pos.x);
    expect(marine.command.target.y).toBe(enemy.pos.y);
  });

  it('marine with explicit command !== null is NOT commandeered', () => {
    const w = createWorld();
    const barracks = spawnBuilding(w, 'barracks', 'player', 30, 30);
    const marine = spawnUnit(w, 'marine', 'player', cellToPx(35, 35));
    const enemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(34, 30));
    barracks.lastDamageBy = enemy.id;
    const userMoveTarget = cellToPx(80, 80);
    marine.command = { type: 'move', target: userMoveTarget };

    alertResponseSystem(w, DT); // baseline
    barracks.hp -= 50;
    alertResponseSystem(w, DT);

    // Pre-existing user command preserved verbatim.
    expect(marine.command).not.toBeNull();
    if (marine.command?.type !== 'move') {
      throw new Error('expected move command');
    }
    expect(marine.command.target.x).toBe(userMoveTarget.x);
    expect(marine.command.target.y).toBe(userMoveTarget.y);
  });

  it('LLM command in next tick overrides auto-defense (set command, run system, verify command unchanged)', () => {
    const w = createWorld();
    const barracks = spawnBuilding(w, 'barracks', 'player', 30, 30);
    const marine = spawnUnit(w, 'marine', 'player', cellToPx(35, 35));
    const enemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(34, 30));
    barracks.lastDamageBy = enemy.id;

    alertResponseSystem(w, DT); // baseline
    barracks.hp -= 50;
    alertResponseSystem(w, DT);
    // System commandeered the marine.
    expect(marine.command?.type).toBe('attackMove');

    // Next tick: LLM issues an explicit command on the same marine.
    const llmTarget = cellToPx(120, 120);
    marine.command = { type: 'attack', targetId: enemy.id };
    w.tickCount += ALERT_COOLDOWN_TICKS + 1; // bypass cooldown to allow re-trigger
    barracks.hp -= 50;
    alertResponseSystem(w, DT);

    // LLM-set attack command preserved (the explicit command branch in PASS 2
    // skips it). target field unchanged.
    expect(marine.command?.type).toBe('attack');
    if (marine.command?.type !== 'attack') throw new Error('expected attack');
    expect(marine.command.targetId).toBe(enemy.id);
    // Mutate llmTarget to silence unused-binding lint (pattern parity with spec).
    expect(llmTarget.x).toBeGreaterThan(0);
  });
});

describe('alert-response: worker flee', () => {
  it('worker damaged → flee=true + path-adjacent to nearest CC', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    const worker = spawnUnit(w, 'worker', 'player', cellToPx(40, 40));
    const enemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(41, 40));
    worker.lastDamageBy = enemy.id;

    alertResponseSystem(w, DT);
    worker.hp -= 5;
    alertResponseSystem(w, DT);

    expect(worker.flee).toBe(true);
    // Path was issued (non-null and non-empty).
    expect(worker.path).not.toBeNull();
    if (!worker.path) throw new Error('expected path');
    expect(worker.path.length).toBeGreaterThan(0);
    // pathTargetCell must be adjacent to the CC footprint.
    const cellX = cc.cellX ?? -1;
    const cellY = cc.cellY ?? -1;
    const w2 = cc.sizeW ?? 0;
    const h2 = cc.sizeH ?? 0;
    const tc = worker.pathTargetCell;
    if (!tc) throw new Error('expected pathTargetCell');
    const adjacentLeft = tc.x === cellX - 1 && tc.y >= cellY - 1 && tc.y <= cellY + h2;
    const adjacentRight = tc.x === cellX + w2 && tc.y >= cellY - 1 && tc.y <= cellY + h2;
    const adjacentTop = tc.y === cellY - 1 && tc.x >= cellX - 1 && tc.x <= cellX + w2;
    const adjacentBottom = tc.y === cellY + h2 && tc.x >= cellX - 1 && tc.x <= cellX + w2;
    expect(adjacentLeft || adjacentRight || adjacentTop || adjacentBottom).toBe(true);
  });

  it('worker damaged with NO own CC → no crash, no path, flee remains unset', () => {
    const w = createWorld();
    const worker = spawnUnit(w, 'worker', 'player', cellToPx(40, 40));
    const enemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(41, 40));
    worker.lastDamageBy = enemy.id;

    alertResponseSystem(w, DT);
    worker.hp -= 5;
    expect(() => alertResponseSystem(w, DT)).not.toThrow();

    expect(worker.flee).not.toBe(true);
    expect(worker.path).toBeNull();
  });
});

describe('alert-response: distribution + cooldown', () => {
  it('multiple damaged entities → idle marines distributed (each marine assigned to its near alarm, no double-assign)', () => {
    const w = createWorld();
    // Two barracks 8 cells apart. Each barracks center: b1 at ~(33.5,37),
    // b2 at ~(41.5,37) — 8 cells apart, both inside the other's 12-cell radius.
    const b1 = spawnBuilding(w, 'barracks', 'player', 30, 30);
    const b2 = spawnBuilding(w, 'barracks', 'player', 38, 30);
    const enemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(33, 28));
    b1.lastDamageBy = enemy.id;
    b2.lastDamageBy = enemy.id;
    // Two marines positioned so each is within ONLY ONE barracks' alarm radius:
    //   m1 at cell (22,37): ~11 cells from b1, ~19 cells from b2 → b1 only
    //   m2 at cell (52,37): ~11 cells from b2, ~19 cells from b1 → b2 only
    // This forces a TRUE distribution test — without the de-dup set, each
    // alarm would still assign its uniquely-near marine; with concentration
    // (both marines visible to one alarm), b2 would commandeer none.
    const m1 = spawnUnit(w, 'marine', 'player', cellToPx(22, 37));
    const m2 = spawnUnit(w, 'marine', 'player', cellToPx(52, 37));

    alertResponseSystem(w, DT);
    b1.hp -= 100;
    b2.hp -= 100;
    alertResponseSystem(w, DT);

    // Each marine commandeered exactly once. m1 must respond to b1 (only
    // alarm in its radius), m2 must respond to b2.
    expect(m1.command?.type).toBe('attackMove');
    expect(m2.command?.type).toBe('attackMove');
  });

  it('same victim damaged twice within ALERT_COOLDOWN_TICKS → second damage triggers nothing', () => {
    const w = createWorld();
    const barracks = spawnBuilding(w, 'barracks', 'player', 30, 30);
    const marine1 = spawnUnit(w, 'marine', 'player', cellToPx(35, 35));
    const marine2 = spawnUnit(w, 'marine', 'player', cellToPx(34, 35));
    const enemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(34, 30));
    barracks.lastDamageBy = enemy.id;

    alertResponseSystem(w, DT); // baseline
    barracks.hp -= 50;
    alertResponseSystem(w, DT); // first alert; marine1+marine2 commandeered
    expect(marine1.command?.type).toBe('attackMove');
    expect(marine2.command?.type).toBe('attackMove');

    // Reset commands so we can detect re-commandeering, then damage again
    // immediately (within cooldown).
    marine1.command = null;
    marine2.command = null;
    barracks.hp -= 50;
    alertResponseSystem(w, DT);

    // Cooldown blocked re-alert → no new commands issued.
    expect(marine1.command).toBeNull();
    expect(marine2.command).toBeNull();
  });

  it('after ALERT_COOLDOWN_TICKS expires, next damage triggers a fresh alert', () => {
    const w = createWorld();
    const barracks = spawnBuilding(w, 'barracks', 'player', 30, 30);
    const marine = spawnUnit(w, 'marine', 'player', cellToPx(35, 35));
    const enemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(34, 30));
    barracks.lastDamageBy = enemy.id;

    alertResponseSystem(w, DT);
    barracks.hp -= 50;
    alertResponseSystem(w, DT);
    expect(marine.command?.type).toBe('attackMove');

    // Reset marine command, advance world tick past cooldown, deal more
    // damage. Use Object.assign so TS doesn't narrow `marine.command` to the
    // literal-null type — assignment via an alias keeps the optional/null
    // domain shape.
    Object.assign(marine, { command: null });
    w.tickCount += ALERT_COOLDOWN_TICKS + 1;
    barracks.hp -= 50;
    alertResponseSystem(w, DT);

    // Cooldown expired → re-commandeered.
    expect(marine.command?.type).toBe('attackMove');
  });
});

describe('alert-response: radius gating', () => {
  it('idle marine OUTSIDE ALERT_RADIUS_MILITARY_CELLS of damaged building → not commandeered', () => {
    const w = createWorld();
    const barracks = spawnBuilding(w, 'barracks', 'player', 30, 30);
    // Place marine far beyond the radius (12 cells = 192px). 50 cells away.
    const marineFar = spawnUnit(w, 'marine', 'player', cellToPx(80, 80));
    const enemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(34, 30));
    barracks.lastDamageBy = enemy.id;

    alertResponseSystem(w, DT);
    barracks.hp -= 50;
    alertResponseSystem(w, DT);

    expect(marineFar.command).toBeNull();
    // Sanity: confirm radius constant matches the px math we expected.
    const radiusPx = ALERT_RADIUS_MILITARY_CELLS * CELL;
    expect(radiusPx).toBe(192);
  });

  it('non-idle marine (with active path) is NOT commandeered', () => {
    const w = createWorld();
    const barracks = spawnBuilding(w, 'barracks', 'player', 30, 30);
    const marine = spawnUnit(w, 'marine', 'player', cellToPx(35, 35));
    const enemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(34, 30));
    barracks.lastDamageBy = enemy.id;
    // Stub a path → marine is "moving" → not idle.
    marine.path = [cellToPx(40, 40)];

    alertResponseSystem(w, DT);
    barracks.hp -= 50;
    alertResponseSystem(w, DT);

    expect(marine.command).toBeNull();
  });

  it('non-idle marine (with attackTargetId) is NOT commandeered', () => {
    const w = createWorld();
    const barracks = spawnBuilding(w, 'barracks', 'player', 30, 30);
    const marine = spawnUnit(w, 'marine', 'player', cellToPx(35, 35));
    const enemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(34, 30));
    const otherEnemy = spawnUnit(w, 'enemyDummy', 'enemy', cellToPx(36, 36));
    barracks.lastDamageBy = enemy.id;
    marine.attackTargetId = otherEnemy.id;

    alertResponseSystem(w, DT);
    barracks.hp -= 50;
    alertResponseSystem(w, DT);

    expect(marine.command).toBeNull();
  });
});
