import type { Vec2 } from '../../types';

// Phase 60-A: Pure ORCA solver — no world / entity references. Operates on
// plain Vec2 / OrcaAgent / HalfPlane structs so movement.ts can build inputs
// per-unit and reuse this module's math without coupling.
//
// Reference: van den Berg et al. 2011 "Reciprocal n-Body Collision Avoidance"
// (RVO2 library Agent::computeNewVelocity). The reciprocal half ("each agent
// takes 50% of the avoidance responsibility") is baked into the half-plane
// origin: point = self.vel + 0.5 * u.
//
// Sign convention (matches RVO2): `u` points from current relative velocity
// to the closest point on the VO boundary. If v is already outside the VO,
// u points BACK toward the boundary (negative magnitude along outward
// direction). The half-plane normal is the OUTWARD-pointing unit vector
// from the VO (i.e. the direction that would expand the feasible region).
// This way the half-plane is trivially satisfied when v is outside the VO,
// and binding only when v is inside.

export interface HalfPlane {
  // Origin point on the boundary line (in velocity space).
  point: Vec2;
  // Unit-length normal pointing into the FEASIBLE side: a velocity v is
  // feasible w.r.t. this plane iff (v - point) · normal >= 0.
  normal: Vec2;
}

export interface OrcaAgent {
  pos: Vec2;
  vel: Vec2;
  radius: number;
}

const EPS = 1e-6;

function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

function lengthSq(v: Vec2): number {
  return v.x * v.x + v.y * v.y;
}

// Build the ORCA half-plane that prevents collision between `self` and
// `other` within time horizon `tau`. Always returns a HalfPlane describing
// the smooth boundary closest to the relative velocity v.
//
// When v is already outside the VO this constraint is trivially satisfied
// (a no-op in the LP). Returning it anyway keeps the plane list stable and
// matches RVO2's behavior. We return null only in pathological cases where
// the math can't produce a meaningful direction (e.g. zero-length u with
// no fallback geometry — the overlap branch handles its own degeneracy).
//
// `selfId`/`otherId` are consulted ONLY in the truly-degenerate fallback
// (exact position overlap AND zero relative velocity) to break symmetry
// reciprocally: self.id < other.id → push self toward +x; self.id > other.id
// → push self toward −x. Pass any value when ids aren't available — the
// fallback also handles the no-id case (both default to 0 → equal sign,
// behaviour matches 60-A's degenerate `(1,0)`).
export function orcaHalfPlaneFor(
  self: OrcaAgent,
  other: OrcaAgent,
  tau: number,
  selfId: number = 0,
  otherId: number = 0,
): HalfPlane | null {
  // Relative position from self → other.
  const px = other.pos.x - self.pos.x;
  const py = other.pos.y - self.pos.y;
  // Relative velocity (self - other), per ORCA convention.
  const vx = self.vel.x - other.vel.x;
  const vy = self.vel.y - other.vel.y;
  const r = self.radius + other.radius;
  const distSq = px * px + py * py;
  const rSq = r * r;

  // u: displacement applied to v to reach the closest VO boundary.
  // outwardDir: unit vector from VO interior toward outside (the half-plane
  // normal — orthogonal to the boundary line, pointing into the feasible
  // half-space). Computed alongside u so the sign is unambiguous regardless
  // of whether v is inside or outside the VO.
  let ux = 0;
  let uy = 0;
  let outwardX = 0;
  let outwardY = 0;

  if (distSq > rSq) {
    // Agents not currently overlapping. Compute u toward closest point on
    // the boundary of the truncated VO.
    // Vector from cutoff-disc center (p/τ) to relative velocity v.
    const wx = vx - px / tau;
    const wy = vy - py / tau;
    const wLenSq = wx * wx + wy * wy;
    const wDotP = wx * px + wy * py;

    if (wDotP < 0 && wDotP * wDotP > rSq * wLenSq) {
      // Closest feature is the truncating disc (cap). Project onto it.
      const wLen = Math.sqrt(wLenSq);
      if (wLen <= EPS) {
        // Degenerate: v sits exactly at the disc center. Push outward
        // along -p/|p| direction (opposite the line connecting centers).
        const pLen = Math.sqrt(distSq);
        const nx = pLen > EPS ? -px / pLen : 1;
        const ny = pLen > EPS ? -py / pLen : 0;
        outwardX = nx;
        outwardY = ny;
        ux = (r / tau) * nx;
        uy = (r / tau) * ny;
      } else {
        // unitW: outward direction from disc center through v.
        const unitWx = wx / wLen;
        const unitWy = wy / wLen;
        outwardX = unitWx;
        outwardY = unitWy;
        // u displaces v to the disc boundary along unitW. Sign is positive
        // when |w| < r/τ (push outward), negative when |w| > r/τ (pull in).
        const factor = r / tau - wLen;
        ux = factor * unitWx;
        uy = factor * unitWy;
      }
    } else {
      // Closest feature is one of the two cone legs (tangent lines from
      // the origin to the VO disc). Project v onto whichever leg lies on
      // its side, take perpendicular u toward the leg.
      const leg = Math.sqrt(distSq - rSq);
      // Leg directions from RVO2:
      //   left:  (p.x*leg - p.y*r,  p.y*leg + p.x*r) / distSq
      //   right: (p.x*leg + p.y*r,  p.y*leg - p.x*r) / distSq
      // Side test: sign of det(p, v) tells which leg v is closer to.
      const detPV = px * vy - py * vx;
      let legDirX: number;
      let legDirY: number;
      let outX: number;
      let outY: number;
      if (detPV > 0) {
        // Left leg. Cone interior lies to the right of legDir (in the
        // standard math-y-up sense). Outward normal points LEFT of legDir:
        // rotate legDir +90° → (-legDir.y, legDir.x).
        legDirX = (px * leg - py * r) / distSq;
        legDirY = (py * leg + px * r) / distSq;
        outX = -legDirY;
        outY = legDirX;
      } else {
        // Right leg. Cone interior lies to the left of legDir. Outward
        // normal points RIGHT of legDir: rotate legDir −90° →
        // (legDir.y, -legDir.x).
        legDirX = (px * leg + py * r) / distSq;
        legDirY = (py * leg - px * r) / distSq;
        outX = legDirY;
        outY = -legDirX;
      }
      outwardX = outX;
      outwardY = outY;
      // Project v onto leg direction, then u = projection - v.
      const proj = vx * legDirX + vy * legDirY;
      ux = proj * legDirX - vx;
      uy = proj * legDirY - vy;
    }
  } else {
    // Currently overlapping (penetration). Push out along the radial
    // direction with a tau-of-tick (50ms) reduced horizon — the constraint
    // must be strong enough to separate within one tick.
    const invTau = 1 / 0.05; // 20Hz tick budget
    const wx = vx - px * invTau;
    const wy = vy - py * invTau;
    const wLenSq = wx * wx + wy * wy;
    const wLen = Math.sqrt(wLenSq);
    if (wLen > EPS) {
      const unitWx = wx / wLen;
      const unitWy = wy / wLen;
      outwardX = unitWx;
      outwardY = unitWy;
      const factor = r * invTau - wLen;
      ux = factor * unitWx;
      uy = factor * unitWy;
    } else {
      // Total degeneracy (overlapping AND zero-relative-velocity). Pick
      // a deterministic mirror-symmetric axis. When p is non-zero we use
      // -p/|p| (the OTHER agent's call sees +p so its outward axis flips,
      // producing reciprocal opposition). When p is ALSO zero (exact
      // stack), no geometric direction exists — fall back to id ordering:
      // self.id < other.id → outward = (+1, 0); self > other → (-1, 0).
      // Reciprocity holds because A-vs-B and B-vs-A see opposite id orderings.
      const pLen = Math.sqrt(distSq);
      let nx: number;
      let ny: number;
      if (pLen > EPS) {
        nx = -px / pLen;
        ny = -py / pLen;
      } else {
        nx = selfId < otherId ? 1 : -1;
        ny = 0;
      }
      outwardX = nx;
      outwardY = ny;
      ux = r * invTau * nx;
      uy = r * invTau * ny;
    }
  }

  // Reciprocal: half plane sits at self.vel + 0.5 * u, normal is the
  // outward direction (pointing into feasible half-space).
  const oLenSq = outwardX * outwardX + outwardY * outwardY;
  if (oLenSq <= EPS * EPS) return null;
  // Outward should already be unit-length, but normalize defensively.
  const oLen = Math.sqrt(oLenSq);
  const nx = outwardX / oLen;
  const ny = outwardY / oLen;
  return {
    point: { x: self.vel.x + 0.5 * ux, y: self.vel.y + 0.5 * uy },
    normal: { x: nx, y: ny },
  };
}

// Clamp a velocity to a circle of given radius (max speed).
function clampToMaxSpeed(v: Vec2, maxSpeed: number): Vec2 {
  const lSq = lengthSq(v);
  const mSq = maxSpeed * maxSpeed;
  if (lSq <= mSq) return { x: v.x, y: v.y };
  const l = Math.sqrt(lSq);
  return { x: (v.x / l) * maxSpeed, y: (v.y / l) * maxSpeed };
}

// 2D LP step (RVO2 linearProgram1): find optimal velocity on plane[i]'s
// boundary line, subject to maxSpeed circle and earlier planes [0..i-1].
// Returns true if feasible; result mutated in place.
//
// `directionOpt` controls the optimization mode:
//   false (default) — minimize |result - optVel|² (closest-point projection).
//   true            — maximize result · optVel (treat optVel as a unit
//                     direction and slide as far along it as constraints
//                     allow). LP3 calls this mode when retreating along the
//                     normal of an unsatisfiable plane.
function linearProgram1(
  planes: readonly HalfPlane[],
  i: number,
  maxSpeed: number,
  optVel: Vec2,
  directionOpt: boolean,
  result: { x: number; y: number },
): boolean {
  const plane = planes[i];
  // Parametrize the boundary line as point + t * dir, where dir is the
  // tangent (rotate normal by −90°: (ny, -nx) gives the convention RVO2 uses).
  // Either tangent direction works as long as we're consistent — we pick
  // (ny, -nx) so that the feasible-side check via det aligns with normal.
  const dirX = plane.normal.y;
  const dirY = -plane.normal.x;

  // Find intersection of boundary line with maxSpeed circle:
  //   |point + t*dir|² = maxSpeed²
  const dotPP = dot(plane.point, plane.point);
  const dotPD = plane.point.x * dirX + plane.point.y * dirY;
  const discriminant = dotPD * dotPD + maxSpeed * maxSpeed - dotPP;
  if (discriminant < 0) {
    // Boundary line doesn't touch the maxSpeed circle — infeasible.
    return false;
  }
  const sqrtDisc = Math.sqrt(discriminant);
  let tLeft = -dotPD - sqrtDisc;
  let tRight = -dotPD + sqrtDisc;

  // Tighten [tLeft, tRight] against earlier planes.
  for (let j = 0; j < i; j++) {
    const pj = planes[j];
    const pjDirX = pj.normal.y;
    const pjDirY = -pj.normal.x;
    // denom = det(dir, pj.dir)
    const denom = dirX * pjDirY - dirY * pjDirX;
    const dx = plane.point.x - pj.point.x;
    const dy = plane.point.y - pj.point.y;
    // numer = det(pj.dir, plane.point - pj.point)
    const numer = pjDirX * dy - pjDirY * dx;

    if (Math.abs(denom) <= EPS) {
      // Parallel: feasibility depends solely on `numer` sign.
      if (numer < 0) return false;
      continue;
    }

    const t = numer / denom;
    if (denom >= 0) {
      // pj bounds tRight from above.
      if (t < tRight) tRight = t;
    } else {
      // pj bounds tLeft from below.
      if (t > tLeft) tLeft = t;
    }
    if (tLeft > tRight) return false;
  }

  let t: number;
  if (directionOpt) {
    // Maximize result · optVel along the line. result · optVel is linear in
    // t with slope (dir · optVel), so the optimum is at one of the endpoints.
    const dirDotOpt = dirX * optVel.x + dirY * optVel.y;
    t = dirDotOpt > 0 ? tRight : tLeft;
  } else {
    // Project optVel onto the boundary, clamped to [tLeft, tRight].
    const tOpt =
      (optVel.x - plane.point.x) * dirX + (optVel.y - plane.point.y) * dirY;
    if (tOpt < tLeft) t = tLeft;
    else if (tOpt > tRight) t = tRight;
    else t = tOpt;
  }

  result.x = plane.point.x + t * dirX;
  result.y = plane.point.y + t * dirY;
  return true;
}

// 2D LP step 2 (RVO2 linearProgram2): start with seed velocity, project
// against each plane in order. Returns the index of the FIRST infeasible
// plane (or planes.length if all feasible).
//
// `directionOpt`:
//   false — `optVel` is a target velocity; seed is `optVel` clamped to the
//           maxSpeed circle, and each LP1 step projects toward it.
//   true  — `optVel` is a unit direction; seed is `maxSpeed * optVel` (full
//           speed along the direction) and each LP1 step slides as far along
//           that direction as the prior planes allow.
function linearProgram2(
  planes: readonly HalfPlane[],
  maxSpeed: number,
  optVel: Vec2,
  directionOpt: boolean,
  result: { x: number; y: number },
): number {
  // Seed.
  if (directionOpt) {
    // optVel is unit; seed at the maxSpeed boundary along that direction.
    result.x = optVel.x * maxSpeed;
    result.y = optVel.y * maxSpeed;
  } else if (lengthSq(optVel) > maxSpeed * maxSpeed) {
    const c = clampToMaxSpeed(optVel, maxSpeed);
    result.x = c.x;
    result.y = c.y;
  } else {
    result.x = optVel.x;
    result.y = optVel.y;
  }

  for (let i = 0; i < planes.length; i++) {
    const plane = planes[i];
    const slack =
      (result.x - plane.point.x) * plane.normal.x +
      (result.y - plane.point.y) * plane.normal.y;
    if (slack >= 0) continue;
    const prevX = result.x;
    const prevY = result.y;
    if (!linearProgram1(planes, i, maxSpeed, optVel, directionOpt, result)) {
      // Restore prior result so the caller (LP3 / outer solveOrca) sees the
      // last-known-feasible state when LP2 partially fails.
      result.x = prevX;
      result.y = prevY;
      return i;
    }
  }
  return planes.length;
}

// 3D LP fallback (RVO2 linearProgram3): when LP2 fails on plane[firstInfeasible]
// the constraints are jointly infeasible. We minimize the *maximum* penetration
// across the unsatisfiable planes. For each plane i from `firstInfeasible`
// that the current `result` violates more than the running `distance`, we
// build a set of "projected" half-planes derived from each prior plane j —
// the geometric intersection of plane[j]'s boundary line with plane[i]'s
// boundary line, with the projected normal pointing away from where the two
// planes' feasible regions DISagree most. Then we run LP2 on those projected
// planes with a direction-optimization to slide as far as possible along
// plane[i]'s outward normal (i.e., minimize how badly we still violate i).
//
// This follows van den Berg 2011 / RVO2 source verbatim. Reciprocity guarantees
// the symmetric stuck-stack case is broken because each agent's `result` will
// land on a slightly different penetration-minimizing point (numerical noise
// between agents' relative-position vectors is enough to pick distinct sides).
function linearProgram3(
  planes: readonly HalfPlane[],
  firstInfeasible: number,
  maxSpeed: number,
  result: { x: number; y: number },
): void {
  let distance = 0;
  for (let i = firstInfeasible; i < planes.length; i++) {
    const pi = planes[i];
    // Penetration of `result` w.r.t. plane i: -slack = (point - result) · normal
    // We process plane i only if it's MORE violated than the running distance.
    const penetration =
      (pi.point.x - result.x) * pi.normal.x +
      (pi.point.y - result.y) * pi.normal.y;
    if (penetration <= distance) continue;

    // Build projected half-planes from each prior plane.
    const projPlanes: HalfPlane[] = [];
    // i-th plane's tangent direction (matches linearProgram1 convention).
    const piDirX = pi.normal.y;
    const piDirY = -pi.normal.x;

    for (let j = 0; j < i; j++) {
      const pj = planes[j];
      const pjDirX = pj.normal.y;
      const pjDirY = -pj.normal.x;
      // determinant = det(piDir, pjDir) = cross(piNormal, pjNormal)
      const determinant = piDirX * pjDirY - piDirY * pjDirX;
      let projPointX: number;
      let projPointY: number;
      if (Math.abs(determinant) <= EPS) {
        // Plane normals are parallel.
        const dotN = pi.normal.x * pj.normal.x + pi.normal.y * pj.normal.y;
        if (dotN > 0) {
          // Same outward direction → plane j is redundant given i (or strictly
          // tighter; LP2 already handled redundancy). Skip.
          continue;
        }
        // Opposite outward directions → infeasibility along this axis.
        // Pick midpoint as projected origin (RVO2 convention; it's a
        // best-effort fallback that keeps the LP non-empty).
        projPointX = 0.5 * (pi.point.x + pj.point.x);
        projPointY = 0.5 * (pi.point.y + pj.point.y);
      } else {
        // Intersection of plane i and plane j boundary lines, parametrized
        // along plane i: point[i] + t * dir[i] where
        // t = det(pjDir, point[i] - point[j]) / determinant
        //   = (point[i] - point[j]) · pj.normal / determinant
        const dx = pi.point.x - pj.point.x;
        const dy = pi.point.y - pj.point.y;
        const t = (dx * pj.normal.x + dy * pj.normal.y) / determinant;
        projPointX = pi.point.x + t * piDirX;
        projPointY = pi.point.y + t * piDirY;
      }
      // Projected line direction: normalize(dir[j] - dir[i]).
      // New normal = perp(newDir) with our convention dir = (n.y, -n.x),
      // so n = (-dir.y, dir.x).
      const newDirX = pjDirX - piDirX;
      const newDirY = pjDirY - piDirY;
      const len = Math.sqrt(newDirX * newDirX + newDirY * newDirY);
      if (len <= EPS) {
        // Directions identical (shouldn't happen — handled by parallel branch
        // above) — skip rather than emit a zero-normal plane.
        continue;
      }
      const ndx = newDirX / len;
      const ndy = newDirY / len;
      projPlanes.push({
        point: { x: projPointX, y: projPointY },
        normal: { x: -ndy, y: ndx },
      });
    }

    // Direction optimization along plane i's outward normal: maximize
    // result · pi.normal so we minimize the residual penetration.
    // RVO2 uses `(-piDir.y, piDir.x)` which equals `pi.normal` in our
    // convention.
    const tempX = result.x;
    const tempY = result.y;
    if (
      linearProgram2(projPlanes, maxSpeed, pi.normal, true, result) <
      projPlanes.length
    ) {
      // Inner LP2 failed — restore so we don't move backwards on penetration.
      result.x = tempX;
      result.y = tempY;
    }
    // Update running max-penetration distance.
    distance =
      (pi.point.x - result.x) * pi.normal.x +
      (pi.point.y - result.y) * pi.normal.y;
  }
}

export function solveOrca(
  prefVel: Vec2,
  planes: readonly HalfPlane[],
  maxSpeed: number,
): Vec2 {
  const result = { x: 0, y: 0 };
  const firstInfeasible = linearProgram2(planes, maxSpeed, prefVel, false, result);
  if (firstInfeasible < planes.length) {
    linearProgram3(planes, firstInfeasible, maxSpeed, result);
  }
  // Final safety: cap to maxSpeed. LP1/LP2/LP3 all respect maxSpeed in
  // exact arithmetic, but floating-point drift can leave us microscopically
  // outside the circle and downstream code (collision response etc.) treats
  // |vel| > maxSpeed as a class-of-its-own bug.
  const lSq = result.x * result.x + result.y * result.y;
  const mSq = maxSpeed * maxSpeed;
  if (lSq > mSq + EPS) {
    const l = Math.sqrt(lSq);
    return { x: (result.x / l) * maxSpeed, y: (result.y / l) * maxSpeed };
  }
  return { x: result.x, y: result.y };
}
