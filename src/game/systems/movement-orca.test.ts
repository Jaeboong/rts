import { describe, expect, it } from 'vitest';
import { CELL } from '../../types';
import { spawnBuilding, spawnUnit } from '../entities';
import type { TileKind } from '../map/types';
import { cellIndex, cellToPx, createWorld, isCellBlocked, pxToCell, type World } from '../world';
import { movementSystem } from './movement';

const DT = 1 / 20;

describe('Phase 60-A: ORCA local steering', () => {
  it('1-agent solo arrives at goal (regression)', () => {
    // Single marine, no neighbors, walking from (100, 100) to (200, 100).
    // After enough ticks, arrives. Path empty.
    const w = createWorld();
    const u = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    u.path = [{ x: 200, y: 100 }];
    // marine speed=70 → 100px takes ~1.43s; 50 ticks at dt=0.05 = 2.5s budget.
    for (let i = 0; i < 50; i++) movementSystem(w, DT);
    expect((u.path ?? []).length).toBe(0);
    // Should be at goal (within arrival radius ≈ 12).
    expect(Math.hypot(u.pos.x - 200, u.pos.y - 100)).toBeLessThanOrEqual(12);
  });

  it('2-agent head-on crossing — no overlap, both arrive', () => {
    // Two marines walking toward each other from (100, 200) and (300, 200),
    // each heading to the other's start. ORCA should bend their paths so
    // they pass without overlapping (sum-of-radii = 20).
    const w = createWorld();
    const a = spawnUnit(w, 'marine', 'player', { x: 100, y: 200 });
    const b = spawnUnit(w, 'marine', 'player', { x: 300, y: 200 });
    a.path = [{ x: 300, y: 200 }];
    b.path = [{ x: 100, y: 200 }];
    const sumR = (a.radius ?? 0) + (b.radius ?? 0);

    let minSeparation = Infinity;
    let aArrivedAt = -1;
    let bArrivedAt = -1;
    const TICKS = 200; // 10s at dt=0.05 — plenty of time.
    for (let i = 0; i < TICKS; i++) {
      movementSystem(w, DT);
      const sep = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y);
      if (sep < minSeparation) minSeparation = sep;
      if (aArrivedAt < 0 && (a.path ?? []).length === 0) aArrivedAt = i;
      if (bArrivedAt < 0 && (b.path ?? []).length === 0) bArrivedAt = i;
      // Hard invariant: never overlap.
      expect(sep).toBeGreaterThanOrEqual(sumR - 1e-3);
    }
    expect(minSeparation).toBeGreaterThanOrEqual(sumR - 1e-3);
    expect(aArrivedAt).toBeGreaterThan(0);
    expect(bArrivedAt).toBeGreaterThan(0);
    console.log(
      `[Phase 60-A] head-on crossing: minSep=${minSeparation.toFixed(2)} ` +
        `(sumR=${sumR}), aArrived@${aArrivedAt}t, bArrived@${bArrivedAt}t`,
    );
  });

  it('combatHold gate prevents movement', () => {
    const w = createWorld();
    const u = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    u.path = [{ x: 300, y: 100 }];
    u.combatHold = true;
    const startX = u.pos.x;
    const startY = u.pos.y;
    movementSystem(w, DT);
    expect(u.pos.x).toBe(startX);
    expect(u.pos.y).toBe(startY);
    expect((u.path ?? []).length).toBeGreaterThan(0);
  });

  it('tank attackEffectMs > 0 prevents movement', () => {
    const w = createWorld();
    const u = spawnUnit(w, 'tank', 'player', { x: 100, y: 100 });
    u.path = [{ x: 300, y: 100 }];
    u.attackEffectMs = 200;
    const startX = u.pos.x;
    const startY = u.pos.y;
    movementSystem(w, DT);
    expect(u.pos.x).toBe(startX);
    expect(u.pos.y).toBe(startY);
  });

  it('arrival oscillation prevention — unit at goal does not drift', () => {
    const w = createWorld();
    const u = spawnUnit(w, 'marine', 'player', { x: 200, y: 200 });
    u.path = [{ x: 200, y: 200 }];
    const startX = u.pos.x;
    const startY = u.pos.y;
    for (let i = 0; i < 10; i++) movementSystem(w, DT);
    expect(u.pos.x).toBeCloseTo(startX, 5);
    expect(u.pos.y).toBeCloseTo(startY, 5);
    expect((u.path ?? []).length).toBe(0);
  });
});

describe('Phase 60-B: ORCA dense crowd robustness', () => {
  it('10 marines moving in same direction don\'t overlap', () => {
    // Note: arrival is tracked per-marine as "ever had path consumed" — a
    // marine that reaches the goal can be later pushed back outside the
    // arrival radius by subsequent arrivals (legitimate ORCA behavior in a
    // shared-goal cluster), so checking final positions misclassifies that
    // case. This test asserts arrival happened, not that it persisted.
    const w = createWorld();
    const marines: ReturnType<typeof spawnUnit>[] = [];
    for (let i = 0; i < 10; i++) {
      const m = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 + i * 20 });
      m.path = [{ x: 500, y: 190 }];
      marines.push(m);
    }
    const sumR = (marines[0].radius ?? 0) * 2;

    let minSeparation = Infinity;
    const arrivedAt: number[] = new Array(marines.length).fill(-1);
    const TICKS = 200;
    for (let t = 0; t < TICKS; t++) {
      movementSystem(w, DT);
      for (let i = 0; i < marines.length; i++) {
        for (let j = i + 1; j < marines.length; j++) {
          const sep = Math.hypot(
            marines[i].pos.x - marines[j].pos.x,
            marines[i].pos.y - marines[j].pos.y,
          );
          if (sep < minSeparation) minSeparation = sep;
          expect(sep).toBeGreaterThanOrEqual(sumR - 0.5);
        }
      }
      for (let i = 0; i < marines.length; i++) {
        if (arrivedAt[i] < 0 && (marines[i].path ?? []).length === 0) {
          arrivedAt[i] = t;
        }
      }
    }
    const arrivedCount = arrivedAt.filter((t) => t >= 0).length;
    const finalDistances = marines.map((m) =>
      Math.hypot(m.pos.x - 500, m.pos.y - 190),
    );
    console.log(
      `[Phase 60-B] 10-marines same-direction: minSep=${minSeparation.toFixed(2)} ` +
        `(sumR=${sumR}), arrived=${arrivedCount}/10 ` +
        `arrivedAt=${arrivedAt.join(',')}`,
    );
    console.log(
      `[Phase 60-B] 10-marines finalDist=${finalDistances.map((d) => d.toFixed(1)).join(',')}`,
    );
    expect(arrivedCount).toBeGreaterThanOrEqual(7);
    for (const d of finalDistances) {
      expect(d).toBeLessThan(120);
    }
  });

  it('head-on group crossing (5 vs 5 marines)', () => {
    const w = createWorld();
    const left: ReturnType<typeof spawnUnit>[] = [];
    const right: ReturnType<typeof spawnUnit>[] = [];
    for (let i = 0; i < 5; i++) {
      const m = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 + i * 25 });
      m.path = [{ x: 600, y: 150 }];
      left.push(m);
    }
    for (let i = 0; i < 5; i++) {
      const m = spawnUnit(w, 'marine', 'player', { x: 500, y: 100 + i * 25 });
      m.path = [{ x: 0, y: 150 }];
      right.push(m);
    }
    const all = [...left, ...right];
    const sumR = (all[0].radius ?? 0) * 2;

    let minSeparation = Infinity;
    let allArrivedTick = -1;
    const TICKS = 300;
    for (let t = 0; t < TICKS; t++) {
      movementSystem(w, DT);
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
          const sep = Math.hypot(
            all[i].pos.x - all[j].pos.x,
            all[i].pos.y - all[j].pos.y,
          );
          if (sep < minSeparation) minSeparation = sep;
          expect(sep).toBeGreaterThanOrEqual(sumR - 0.5);
        }
      }
      if (
        allArrivedTick < 0 &&
        all.every((m) => (m.path ?? []).length === 0)
      ) {
        allArrivedTick = t;
      }
    }
    expect(allArrivedTick).toBeGreaterThan(0);
    console.log(
      `[Phase 60-B] 5v5 head-on crossing: minSep=${minSeparation.toFixed(2)} ` +
        `(sumR=${sumR}), allArrived@${allArrivedTick}t`,
    );
  });

  it('stuck-stack symmetry break (3 marines at same position)', () => {
    const w = createWorld();
    const marines: ReturnType<typeof spawnUnit>[] = [];
    for (let i = 0; i < 3; i++) {
      const m = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
      m.path = [{ x: 200, y: 100 }];
      marines.push(m);
    }
    for (let t = 0; t < 5; t++) movementSystem(w, DT);
    const xs = marines.map((m) => m.pos.x);
    const ys = marines.map((m) => m.pos.y);
    const spreadX = Math.max(...xs) - Math.min(...xs);
    const spreadY = Math.max(...ys) - Math.min(...ys);
    expect(spreadX > 5 || spreadY > 5).toBe(true);
    console.log(
      `[Phase 60-B] stuck-stack 3-marines: spreadX=${spreadX.toFixed(2)} ` +
        `spreadY=${spreadY.toFixed(2)}`,
    );
  });
});

function paintWall(w: World, kind: TileKind, cx: number, cy: number, len: number, axis: 'x' | 'y'): void {
  for (let i = 0; i < len; i++) {
    const x = axis === 'x' ? cx + i : cx;
    const y = axis === 'x' ? cy : cy + i;
    w.tiles[cellIndex(x, y)] = kind;
  }
}

describe('Phase 60-C: ORCA-aware static obstacles', () => {
  it('marine alongside a wall does not drift into wall', () => {
    const w = createWorld();
    paintWall(w, 'water-1', 0, 10, 30, 'x');
    const m = spawnUnit(w, 'marine', 'player', { x: 40, y: 200 });
    m.path = [{ x: 460, y: 200 }];

    let minClearance = Infinity;
    let penetrations = 0;
    const TICKS = 200;
    for (let t = 0; t < TICKS; t++) {
      movementSystem(w, DT);
      const cell = pxToCell(m.pos);
      if (isCellBlocked(w, cell.x, cell.y)) penetrations++;
      const wallBottom = 11 * CELL;
      const verticalSep = m.pos.y - wallBottom;
      if (verticalSep < minClearance) minClearance = verticalSep;
    }
    expect(penetrations).toBe(0);
    expect(minClearance).toBeGreaterThan((m.radius ?? 10) - 0.5);
    console.log(
      `[Phase 60-C] alongside-wall: penetrations=${penetrations} ` +
        `minClearance=${minClearance.toFixed(2)} (radius=${m.radius})`,
    );
  });

  it('marine pushed toward wall by neighbor stops at wall', () => {
    const w = createWorld();
    paintWall(w, 'water-1', 0, 10, 30, 'x');
    const a = spawnUnit(w, 'marine', 'player', { x: 200, y: 195 });
    const b = spawnUnit(w, 'marine', 'player', { x: 200, y: 230 });
    a.path = [{ x: 400, y: 195 }];
    b.path = [{ x: 400, y: 195 }];

    let aPenetrations = 0;
    let bPenetrations = 0;
    const sumR = (a.radius ?? 0) + (b.radius ?? 0);
    let minSep = Infinity;
    const TICKS = 200;
    for (let t = 0; t < TICKS; t++) {
      movementSystem(w, DT);
      const aCell = pxToCell(a.pos);
      const bCell = pxToCell(b.pos);
      if (isCellBlocked(w, aCell.x, aCell.y)) aPenetrations++;
      if (isCellBlocked(w, bCell.x, bCell.y)) bPenetrations++;
      const sep = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y);
      if (sep < minSep) minSep = sep;
    }
    expect(aPenetrations).toBe(0);
    expect(bPenetrations).toBe(0);
    expect(minSep).toBeGreaterThanOrEqual(sumR - 0.5);
    console.log(
      `[Phase 60-C] neighbor-push-into-wall: aPen=${aPenetrations} ` +
        `bPen=${bPenetrations} minSep=${minSep.toFixed(2)} sumR=${sumR}`,
    );
  });

  it('worker spawning on supplyDepot cell can leave (regression)', () => {
    const w = createWorld();
    spawnBuilding(w, 'supplyDepot', 'player', 35, 40);
    const startCell = { x: 37, y: 42 };
    expect(isCellBlocked(w, startCell.x, startCell.y)).toBe(true);
    const worker = spawnUnit(w, 'worker', 'player', cellToPx(startCell.x, startCell.y));
    worker.path = [cellToPx(45, 42)];

    for (let t = 0; t < 60; t++) movementSystem(w, DT);

    const endCell = pxToCell(worker.pos);
    expect(isCellBlocked(w, endCell.x, endCell.y)).toBe(false);
    console.log(
      `[Phase 60-C] worker-on-depot regression: start=${startCell.x},${startCell.y} ` +
        `end=${endCell.x},${endCell.y} pos=${worker.pos.x.toFixed(1)},${worker.pos.y.toFixed(1)}`,
    );
  });

  it('narrow corridor — marine passes through', () => {
    // 1-cell gap is geometrically infeasible at marine radius=10 + obstacle
    // radius=8 = 18px sumR vs 16px gap. Test uses 2-cell gap (32px walkable).
    const w = createWorld();
    paintWall(w, 'water-1', 5, 10, 40, 'x');
    paintWall(w, 'water-1', 5, 13, 40, 'x');
    const m = spawnUnit(w, 'marine', 'player', { x: 96, y: 192 });
    m.path = [{ x: 660, y: 192 }];

    let penetrations = 0;
    const TICKS = 250;
    let arrivedAt = -1;
    for (let t = 0; t < TICKS; t++) {
      movementSystem(w, DT);
      const cell = pxToCell(m.pos);
      if (isCellBlocked(w, cell.x, cell.y)) penetrations++;
      if (arrivedAt < 0 && (m.path ?? []).length === 0) arrivedAt = t;
    }
    expect(penetrations).toBe(0);
    expect(arrivedAt).toBeGreaterThan(0);
    console.log(
      `[Phase 60-C] narrow-corridor: penetrations=${penetrations} ` +
        `arrivedAt=${arrivedAt}t finalPos=${m.pos.x.toFixed(1)},${m.pos.y.toFixed(1)}`,
    );
  });
});

// Perf-only suite — skipped in normal CI. Enable by changing `describe.skip`
// to `describe` to measure ORCA cost at scale.
//
// Last measurement (2026-04-27, 200 units, ~10 ticks warmup, 20 sample ticks):
//   avg ≈ 1.4-1.8 ms, p95 ≈ 2.4-2.9 ms across 5 separate runs (vitest
//   environment, single-threaded Node.js). Real game environment will
//   differ — Chrome's V8 may be faster due to TurboFan, or slower due to
//   other tick subsystems competing. Comfortably within the 5ms/tick
//   budget the prompt set, with ~3× headroom over the 10ms loose bound.
describe.skip('Phase 60-B perf: 200 units one-tick movement cost', () => {
  it('avg < 10ms, p95 < 20ms', () => {
    const w = createWorld();
    const N = 200;
    let id = 0;
    for (let row = 0; row < 10; row++) {
      for (let col = 0; col < 20; col++) {
        if (id >= N) break;
        const m = spawnUnit(w, 'marine', 'player', {
          x: 100 + col * 35,
          y: 100 + row * 35,
        });
        m.path = [{
          x: 1500 + ((id * 97) % 200),
          y: 200 + ((id * 113) % 600),
        }];
        id++;
      }
    }
    for (let t = 0; t < 10; t++) movementSystem(w, DT);
    const samples: number[] = [];
    for (let t = 0; t < 20; t++) {
      const start = performance.now();
      movementSystem(w, DT);
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
    const p95 = samples[Math.floor(samples.length * 0.95)];
    console.log(
      `[Phase 60-B perf] N=${N}: avg=${avg.toFixed(2)}ms p95=${p95.toFixed(2)}ms ` +
        `min=${samples[0].toFixed(2)}ms max=${samples[samples.length - 1].toFixed(2)}ms`,
    );
    expect(avg).toBeLessThan(10);
    expect(p95).toBeLessThan(20);
  });
});
