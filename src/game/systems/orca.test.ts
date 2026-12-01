import { describe, expect, it } from 'vitest';

import type { Vec2 } from '../../types';
import { orcaHalfPlaneFor, solveOrca, type HalfPlane, type OrcaAgent } from './orca';

describe('orcaHalfPlaneFor', () => {
  it('head-on approach produces a constraint with normal roughly along the relative-position axis', () => {
    // Two agents on the X axis, each walking toward the other. Head-on
    // collision predicted within τ. The half-plane normal should push the
    // self agent's velocity perpendicular-ish to the closing axis.
    const self: OrcaAgent = {
      pos: { x: 0, y: 0 },
      vel: { x: 50, y: 0 },
      radius: 10,
    };
    const other: OrcaAgent = {
      pos: { x: 100, y: 0 },
      vel: { x: -50, y: 0 },
      radius: 10,
    };
    const plane = orcaHalfPlaneFor(self, other, 1);
    expect(plane).not.toBeNull();
    // For symmetric head-on along x, w should have a meaningful x component
    // that pushes self's velocity backward (normal.x should be negative —
    // feasible side is the one with smaller x).
    if (!plane) throw new Error('expected a plane');
    expect(plane.normal.x).toBeLessThan(0);
    // Normal magnitude is unit-length.
    const nLen = Math.hypot(plane.normal.x, plane.normal.y);
    expect(nLen).toBeCloseTo(1, 5);
  });

  it('passing parallel paths (no collision predicted) returns a trivially-satisfied plane', () => {
    // Two agents walking the same direction at the same speed, side by side
    // beyond their combined radii. Relative velocity is zero, relative
    // position is laterally far. RVO2 still emits a constraint, but
    // self.vel must already lie on the feasible side (slack ≥ 0).
    const self: OrcaAgent = {
      pos: { x: 0, y: 0 },
      vel: { x: 50, y: 0 },
      radius: 10,
    };
    const other: OrcaAgent = {
      pos: { x: 0, y: 100 },
      vel: { x: 50, y: 0 },
      radius: 10,
    };
    const plane = orcaHalfPlaneFor(self, other, 1);
    if (!plane) throw new Error('expected a plane');
    const slack =
      (self.vel.x - plane.point.x) * plane.normal.x +
      (self.vel.y - plane.point.y) * plane.normal.y;
    expect(slack).toBeGreaterThanOrEqual(-1e-6);
  });

  it('zero-distance overlap fallback yields a half-plane on a deterministic axis', () => {
    // Two agents perfectly stacked. p = 0, v = 0. Algorithm must still
    // produce a non-null half-plane along the deterministic (1, 0) axis
    // (mirror-symmetric: the other agent's call sees -p still at zero, so
    // both sides pick the same axis but in opposite signs via the
    // reciprocal half-plane shift).
    const self: OrcaAgent = {
      pos: { x: 0, y: 0 },
      vel: { x: 0, y: 0 },
      radius: 10,
    };
    const other: OrcaAgent = {
      pos: { x: 0, y: 0 },
      vel: { x: 0, y: 0 },
      radius: 10,
    };
    const plane = orcaHalfPlaneFor(self, other, 1);
    expect(plane).not.toBeNull();
    if (!plane) throw new Error('expected a plane');
    // Unit-length normal.
    const nLen = Math.hypot(plane.normal.x, plane.normal.y);
    expect(nLen).toBeCloseTo(1, 5);
  });

  it('zero-distance with offset partner produces opposite normals (reciprocity)', () => {
    // Confirm two agents at different positions get mirror-symmetric
    // half-planes — the dot product of their normals should be ≈ -1.
    const a: OrcaAgent = { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, radius: 10 };
    const b: OrcaAgent = { pos: { x: 5, y: 0 }, vel: { x: 0, y: 0 }, radius: 10 };
    const planeA = orcaHalfPlaneFor(a, b, 1);
    const planeB = orcaHalfPlaneFor(b, a, 1);
    if (!planeA || !planeB) throw new Error('expected both planes');
    const cos = planeA.normal.x * planeB.normal.x + planeA.normal.y * planeB.normal.y;
    // Direct reciprocity: roughly antiparallel normals.
    expect(cos).toBeLessThan(-0.9);
  });
});

describe('solveOrca', () => {
  const noPlanes: readonly HalfPlane[] = [];

  it('no planes, prefVel below maxSpeed → returns prefVel verbatim', () => {
    const prefVel: Vec2 = { x: 30, y: 0 };
    const out = solveOrca(prefVel, noPlanes, 100);
    expect(out.x).toBeCloseTo(30, 6);
    expect(out.y).toBeCloseTo(0, 6);
  });

  it('no planes, prefVel above maxSpeed → returns prefVel clamped to maxSpeed', () => {
    const prefVel: Vec2 = { x: 200, y: 0 };
    const out = solveOrca(prefVel, noPlanes, 50);
    expect(Math.hypot(out.x, out.y)).toBeCloseTo(50, 5);
    // Direction preserved.
    expect(out.x).toBeCloseTo(50, 5);
  });

  it('single plane, prefVel violating → projection lands on boundary, magnitude ≤ maxSpeed', () => {
    // Plane: feasible side is x ≥ 0 (normal +x, point at origin).
    const planes: HalfPlane[] = [
      { point: { x: 0, y: 0 }, normal: { x: 1, y: 0 } },
    ];
    const prefVel: Vec2 = { x: -30, y: 20 };
    const out = solveOrca(prefVel, planes, 50);
    // x should be clamped to 0 (boundary).
    expect(out.x).toBeCloseTo(0, 5);
    // y should be preserved (it's along the plane's tangent).
    expect(out.y).toBeCloseTo(20, 5);
    // Within max speed.
    expect(Math.hypot(out.x, out.y)).toBeLessThanOrEqual(50 + 1e-6);
  });

  it('two compatible planes, prefVel violating both → returns velocity satisfying both', () => {
    // Two perpendicular planes: x ≥ 0 (normal +x) and y ≥ 0 (normal +y).
    // Feasible region is the +x +y quadrant. prefVel in -x -y violates
    // both. Solver should return the corner near origin (clamped to 0,0
    // since that's the closest feasible point inside maxSpeed).
    const planes: HalfPlane[] = [
      { point: { x: 0, y: 0 }, normal: { x: 1, y: 0 } },
      { point: { x: 0, y: 0 }, normal: { x: 0, y: 1 } },
    ];
    const prefVel: Vec2 = { x: -30, y: -40 };
    const out = solveOrca(prefVel, planes, 100);
    // Both half-planes satisfied: x ≥ 0 - eps, y ≥ 0 - eps.
    expect(out.x).toBeGreaterThanOrEqual(-1e-5);
    expect(out.y).toBeGreaterThanOrEqual(-1e-5);
    expect(Math.hypot(out.x, out.y)).toBeLessThanOrEqual(100 + 1e-6);
  });

  it('degenerate near-zero-distance pair → both agents pick mirror-symmetric velocities', () => {
    // Two near-stacked agents (small offset along x) with identical
    // prefVel. The reciprocal half-planes should oppose each other along
    // the connecting axis, producing different projected velocities (one
    // shifted +x relative to the other).
    const a: OrcaAgent = { pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 }, radius: 10 };
    const b: OrcaAgent = { pos: { x: 5, y: 0 }, vel: { x: 0, y: 0 }, radius: 10 };
    const planeForA = orcaHalfPlaneFor(a, b, 1);
    const planeForB = orcaHalfPlaneFor(b, a, 1);
    if (!planeForA || !planeForB) throw new Error('expected both planes');

    const prefVel: Vec2 = { x: 50, y: 0 };
    const outA = solveOrca(prefVel, [planeForA], 100);
    const outB = solveOrca(prefVel, [planeForB], 100);
    // Outputs must differ along the connecting axis: a is pushed in -x
    // direction, b in +x direction (or vice versa). Magnitude of difference
    // along x must be nontrivial.
    expect(Math.abs(outA.x - outB.x)).toBeGreaterThan(1);
  });
});
