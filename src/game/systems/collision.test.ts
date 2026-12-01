import { describe, expect, it } from 'vitest';
import { UNIT_DEFS } from '../balance';
import { spawnBuilding, spawnUnit } from '../entities';
import { cellToPx, createWorld } from '../world';
import { runCollisionSystem } from './collision';

const EPS = 1e-4;

function distance(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  return Math.sqrt(dx * dx + dy * dy);
}

describe('collision system — separation push', () => {
  it('two marines exactly overlapping separate to at least rA+rB', () => {
    const w = createWorld();
    const a = spawnUnit(w, 'marine', 'player', cellToPx(10, 10));
    const b = spawnUnit(w, 'marine', 'player', { ...a.pos });
    const r = UNIT_DEFS.marine.radius;

    runCollisionSystem(w);

    const d = distance(a.pos.x, a.pos.y, b.pos.x, b.pos.y);
    expect(d).toBeGreaterThanOrEqual(r + r - EPS);
  });

  it('two marines slightly overlapping separate to exactly rA+rB', () => {
    const w = createWorld();
    const r = UNIT_DEFS.marine.radius;
    const a = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    // Place B so they overlap by 4 px along x-axis.
    const b = spawnUnit(w, 'marine', 'player', { x: 100 + 2 * r - 4, y: 100 });

    runCollisionSystem(w);

    const d = distance(a.pos.x, a.pos.y, b.pos.x, b.pos.y);
    expect(d).toBeCloseTo(2 * r, 5);
  });

  it('two marines straddling a bucket boundary still separate to exactly rA+rB (Phase 46.5 dedupe)', () => {
    // Spatial-grid bucket = 64 px. Both units' AABBs span the x=64 boundary,
    // so each is inserted into TWO buckets and appears twice in the other's
    // broad-phase candidate list. Without per-`a` dedupe this caused 2× overlap
    // application and units flew apart to ~2× the correct distance.
    const w = createWorld();
    const r = UNIT_DEFS.marine.radius;
    const a = spawnUnit(w, 'marine', 'player', { x: 60, y: 100 });
    const b = spawnUnit(w, 'marine', 'player', { x: 62, y: 100 });

    runCollisionSystem(w);

    const d = distance(a.pos.x, a.pos.y, b.pos.x, b.pos.y);
    expect(d).toBeCloseTo(2 * r, 5);
  });

  it('two marines at exactly rA+rB do not move', () => {
    const w = createWorld();
    const r = UNIT_DEFS.marine.radius;
    const a = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    const b = spawnUnit(w, 'marine', 'player', { x: 100 + 2 * r, y: 100 });
    const beforeA = { ...a.pos };
    const beforeB = { ...b.pos };

    runCollisionSystem(w);

    expect(a.pos.x).toBeCloseTo(beforeA.x, 9);
    expect(a.pos.y).toBeCloseTo(beforeA.y, 9);
    expect(b.pos.x).toBeCloseTo(beforeB.x, 9);
    expect(b.pos.y).toBeCloseTo(beforeB.y, 9);
  });

  it('two marines far apart do not move', () => {
    const w = createWorld();
    const a = spawnUnit(w, 'marine', 'player', cellToPx(5, 5));
    const b = spawnUnit(w, 'marine', 'player', cellToPx(40, 40));
    const beforeA = { ...a.pos };
    const beforeB = { ...b.pos };

    runCollisionSystem(w);

    expect(a.pos).toEqual(beforeA);
    expect(b.pos).toEqual(beforeB);
  });

  // Phase 68-B: workers are excluded from unit-vs-unit collision entirely.
  // They pass through other workers AND through military freely. The
  // following three tests pin that contract — workers don't move, and their
  // non-worker neighbour also doesn't move because no pair forms (worker is
  // not an `isCollisionParticipant`). Building/grid occupancy still blocks
  // workers from walking THROUGH a building; that's a pathfinding concern,
  // not collision.
  it('two workers overlapping → neither moves (workers excluded from collision)', () => {
    const w = createWorld();
    const a = spawnUnit(w, 'worker', 'player', { x: 100, y: 100 });
    const b = spawnUnit(w, 'worker', 'player', { x: 105, y: 100 });
    const beforeA = { ...a.pos };
    const beforeB = { ...b.pos };

    runCollisionSystem(w);

    expect(a.pos).toEqual(beforeA);
    expect(b.pos).toEqual(beforeB);
  });

  it('worker + marine overlapping → no displacement on either (worker not a participant)', () => {
    const w = createWorld();
    const rW = UNIT_DEFS.worker.radius;
    const rM = UNIT_DEFS.marine.radius;
    const overlap = 4;
    const worker = spawnUnit(w, 'worker', 'player', { x: 100, y: 100 });
    const marine = spawnUnit(w, 'marine', 'player', {
      x: 100 + rW + rM - overlap,
      y: 100,
    });
    const beforeW = { ...worker.pos };
    const beforeM = { ...marine.pos };

    runCollisionSystem(w);

    expect(worker.pos.x).toBeCloseTo(beforeW.x, 9);
    expect(worker.pos.y).toBeCloseTo(beforeW.y, 9);
    expect(marine.pos.x).toBeCloseTo(beforeM.x, 9);
    expect(marine.pos.y).toBeCloseTo(beforeM.y, 9);
  });

  it('worker + active-gather worker overlapping → no displacement (workers excluded)', () => {
    const w = createWorld();
    const a = spawnUnit(w, 'worker', 'player', { x: 200, y: 200 });
    const b = spawnUnit(w, 'worker', 'player', { x: 205, y: 200 });
    a.gatherSubState = 'depositing';
    const beforeA = { ...a.pos };
    const beforeB = { ...b.pos };

    runCollisionSystem(w);

    expect(a.pos).toEqual(beforeA);
    expect(b.pos).toEqual(beforeB);
  });

  it('buildings do not participate in collision', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // Place a marine on top of the CC center; building shouldn't move.
    const marine = spawnUnit(w, 'marine', 'player', { ...cc.pos });
    const beforeCC = { ...cc.pos };

    runCollisionSystem(w);

    expect(cc.pos).toEqual(beforeCC);
    // Marine also doesn't move because the CC isn't a participant.
    // Only verify the building stayed put — that's the contract.
    expect(marine.id).toBeDefined();
  });
});

describe('Phase 59 isExempt: moving rigid + medic always kickable', () => {
  // Moving = path is a non-empty array. Static = path is null/undefined.
  // Pair-matrix coverage:
  //   moving non-medic + moving non-medic → both exempt → skip
  //   moving non-medic + medic            → medic full-pushed
  //   moving non-medic + static non-medic → static full-pushed
  //   gather-worker    + static non-medic → static full-pushed (regression)
  //   gather-worker    + moving non-medic → both exempt → skip (documented trade-off)
  //   static non-medic + static non-medic → half-half (regression)
  //   medic + medic    (any movement state) → half-half (medic override)

  it('two moving marines just-overlapping → both rigid, no displacement', () => {
    const w = createWorld();
    const r = UNIT_DEFS.marine.radius;
    const overlap = 4;
    const a = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    const b = spawnUnit(w, 'marine', 'player', {
      x: 100 + 2 * r - overlap,
      y: 100,
    });
    a.path = [{ x: 500, y: 500 }];
    b.path = [{ x: 500, y: 500 }];
    const beforeA = { ...a.pos };
    const beforeB = { ...b.pos };

    runCollisionSystem(w);

    expect(a.pos.x).toBeCloseTo(beforeA.x, 9);
    expect(a.pos.y).toBeCloseTo(beforeA.y, 9);
    expect(b.pos.x).toBeCloseTo(beforeB.x, 9);
    expect(b.pos.y).toBeCloseTo(beforeB.y, 9);
  });

  it('moving marine + static marine → static moves full overlap', () => {
    const w = createWorld();
    const r = UNIT_DEFS.marine.radius;
    const overlap = 4;
    const moving = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    const stat = spawnUnit(w, 'marine', 'player', {
      x: 100 + 2 * r - overlap,
      y: 100,
    });
    moving.path = [{ x: 500, y: 500 }];
    expect(stat.path).toBeNull();
    const beforeMoving = { ...moving.pos };
    const beforeStatic = { ...stat.pos };

    runCollisionSystem(w);

    expect(moving.pos.x).toBeCloseTo(beforeMoving.x, 9);
    expect(moving.pos.y).toBeCloseTo(beforeMoving.y, 9);
    expect(stat.pos.x).toBeCloseTo(beforeStatic.x + overlap, 5);
    expect(stat.pos.y).toBeCloseTo(beforeStatic.y, 5);
  });

  it('moving marine + moving medic → medic full-pushed (medic override)', () => {
    const w = createWorld();
    const rM = UNIT_DEFS.marine.radius;
    const rMed = UNIT_DEFS.medic.radius;
    const overlap = 4;
    const marine = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    const medic = spawnUnit(w, 'medic', 'player', {
      x: 100 + rM + rMed - overlap,
      y: 100,
    });
    marine.path = [{ x: 500, y: 500 }];
    medic.path = [{ x: 500, y: 500 }];
    const beforeMarine = { ...marine.pos };
    const beforeMedic = { ...medic.pos };

    runCollisionSystem(w);

    expect(marine.pos.x).toBeCloseTo(beforeMarine.x, 9);
    expect(marine.pos.y).toBeCloseTo(beforeMarine.y, 9);
    expect(medic.pos.x).toBeCloseTo(beforeMedic.x + overlap, 5);
    expect(medic.pos.y).toBeCloseTo(beforeMedic.y, 5);
  });

  it('moving marine + static medic → medic full-pushed', () => {
    const w = createWorld();
    const rM = UNIT_DEFS.marine.radius;
    const rMed = UNIT_DEFS.medic.radius;
    const overlap = 4;
    const marine = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    const medic = spawnUnit(w, 'medic', 'player', {
      x: 100 + rM + rMed - overlap,
      y: 100,
    });
    marine.path = [{ x: 500, y: 500 }];
    expect(medic.path).toBeNull();
    const beforeMarine = { ...marine.pos };
    const beforeMedic = { ...medic.pos };

    runCollisionSystem(w);

    expect(marine.pos.x).toBeCloseTo(beforeMarine.x, 9);
    expect(marine.pos.y).toBeCloseTo(beforeMarine.y, 9);
    expect(medic.pos.x).toBeCloseTo(beforeMedic.x + overlap, 5);
    expect(medic.pos.y).toBeCloseTo(beforeMedic.y, 5);
  });

  // Phase 68-B: worker-vs-marine pairs (formerly two scenarios under Phase
  // 59's exempt rule) collapse into one: workers don't participate in
  // collision regardless of gather state or marine motion. Pinned for both
  // motion configurations of the marine.
  it('worker + static marine → no displacement (worker excluded, no pair forms)', () => {
    const w = createWorld();
    const rW = UNIT_DEFS.worker.radius;
    const rM = UNIT_DEFS.marine.radius;
    const overlap = 4;
    const worker = spawnUnit(w, 'worker', 'player', { x: 100, y: 100 });
    const marine = spawnUnit(w, 'marine', 'player', {
      x: 100 + rW + rM - overlap,
      y: 100,
    });
    expect(marine.path).toBeNull();
    const beforeWorker = { ...worker.pos };
    const beforeMarine = { ...marine.pos };

    runCollisionSystem(w);

    expect(worker.pos.x).toBeCloseTo(beforeWorker.x, 9);
    expect(worker.pos.y).toBeCloseTo(beforeWorker.y, 9);
    expect(marine.pos.x).toBeCloseTo(beforeMarine.x, 9);
    expect(marine.pos.y).toBeCloseTo(beforeMarine.y, 9);
  });

  it('worker + moving marine → no displacement (worker excluded)', () => {
    const w = createWorld();
    const rW = UNIT_DEFS.worker.radius;
    const rM = UNIT_DEFS.marine.radius;
    const overlap = 4;
    const worker = spawnUnit(w, 'worker', 'player', { x: 100, y: 100 });
    const marine = spawnUnit(w, 'marine', 'player', {
      x: 100 + rW + rM - overlap,
      y: 100,
    });
    marine.path = [{ x: 500, y: 500 }];
    const beforeWorker = { ...worker.pos };
    const beforeMarine = { ...marine.pos };

    runCollisionSystem(w);

    expect(worker.pos.x).toBeCloseTo(beforeWorker.x, 9);
    expect(worker.pos.y).toBeCloseTo(beforeWorker.y, 9);
    expect(marine.pos.x).toBeCloseTo(beforeMarine.x, 9);
    expect(marine.pos.y).toBeCloseTo(beforeMarine.y, 9);
  });

  it('two static marines just-overlapping → half-half displacement (regression)', () => {
    const w = createWorld();
    const r = UNIT_DEFS.marine.radius;
    const overlap = 4;
    const a = spawnUnit(w, 'marine', 'player', { x: 100, y: 100 });
    const b = spawnUnit(w, 'marine', 'player', {
      x: 100 + 2 * r - overlap,
      y: 100,
    });
    expect(a.path).toBeNull();
    expect(b.path).toBeNull();
    const beforeA = { ...a.pos };
    const beforeB = { ...b.pos };

    runCollisionSystem(w);

    expect(a.pos.x).toBeCloseTo(beforeA.x - overlap / 2, 5);
    expect(a.pos.y).toBeCloseTo(beforeA.y, 5);
    expect(b.pos.x).toBeCloseTo(beforeB.x + overlap / 2, 5);
    expect(b.pos.y).toBeCloseTo(beforeB.y, 5);
  });

  it('two moving medics just-overlapping → half-half (medic override beats moving check)', () => {
    const w = createWorld();
    const r = UNIT_DEFS.medic.radius;
    const overlap = 4;
    const a = spawnUnit(w, 'medic', 'player', { x: 100, y: 100 });
    const b = spawnUnit(w, 'medic', 'player', {
      x: 100 + 2 * r - overlap,
      y: 100,
    });
    a.path = [{ x: 500, y: 500 }];
    b.path = [{ x: 500, y: 500 }];
    const beforeA = { ...a.pos };
    const beforeB = { ...b.pos };

    runCollisionSystem(w);

    expect(a.pos.x).toBeCloseTo(beforeA.x - overlap / 2, 5);
    expect(a.pos.y).toBeCloseTo(beforeA.y, 5);
    expect(b.pos.x).toBeCloseTo(beforeB.x + overlap / 2, 5);
    expect(b.pos.y).toBeCloseTo(beforeB.y, 5);
  });
});
