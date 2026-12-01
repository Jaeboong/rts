import { CELL, type Entity, type EntityId, type Vec2 } from '../../types';
import { findPath } from '../pathfinding';
import { cellIndex, inBounds, isCellBlocked, pxToCell, type World } from '../world';
import { orcaHalfPlaneFor, solveOrca, type HalfPlane, type OrcaAgent } from './orca';
import { queryRadius, updateEntityInGrid } from './spatial-grid';

const REPATH_INTERVAL = 0.5;
const repathTimer = new Map<number, number>();

// Phase 60-A: ORCA local-steering tunables.
//
//   SENSE_RADIUS — broad-phase radius for neighbour query in PASS B. Must
//   exceed the largest distance at which an ORCA constraint can bind for
//   this τ. With τ=1, max relevant separation is roughly maxSpeed*τ + r ≈
//   70+12 = 82px. 64 is a tight fit but still catches the marine head-on
//   case (constraint binds ~160px between centres → ~150px to neighbour
//   surface, but the BUCKET-aligned grid query rounds out to 64-px chunks
//   so adjacent buckets are always inspected. If we miss a neighbour the
//   collision system catches the overlap as a safety net.)
//
//   TIME_HORIZON — τ in seconds. Bigger = anticipate further ahead but
//   over-react to non-issues. 1.0 is the RVO2 default and works well for
//   our 50-px movement-per-second scale.
//
//   ARRIVAL_RADIUS_PADDING — extra pixels added to a unit's radius for
//   waypoint consumption. Without this, units that end up off the path
//   axis after ORCA deflection oscillate around the goal; padding 2 gives
//   them a small dead-band.
const SENSE_RADIUS = 64;
const TIME_HORIZON = 1.0;
const ARRIVAL_RADIUS_PADDING = 2;

// Phase 60-C: ORCA-aware static obstacle handling.
//
//   OBSTACLE_SCAN_RADIUS — half-extent in CELLS for the centered scan that
//   collects blocked cells around the unit. 2 cells = 32px axis-aligned reach
//   (5×5 window). Tighter than SENSE_RADIUS because obstacles don't move so
//   the time-horizon math doesn't need to project as far ahead. At marine
//   speed=70 over τ=0.5s, the binding radius is ~35px + sumR(=18) ≈ 53px ≈
//   3.3 cells; 2 covers axis-aligned cases comfortably and diagonals reach
//   further, bumped to 3 if "pushed toward wall" leaks (it didn't in CI).
//
//   OBSTACLE_TIME_HORIZON — τ for static-obstacle planes. Shorter than the
//   1s agent τ because stationary discs need less anticipation; the closer
//   plane gives smoother wall-skirting and reduces the half-strength
//   constraint problem (static obstacles get reciprocal half from
//   orcaHalfPlaneFor but never take their share, so a closer plane partly
//   compensates).
//
//   OBSTACLE_RADIUS — disc radius assigned to a blocked cell. CELL/2 places
//   the disc boundary flush against neighbouring walkable cells, which is
//   the geometric truth — but ORCA's reciprocal split halves the constraint
//   strength. CELL/2 was sufficient in tests; raise toward CELL only if
//   penetration shows up empirically.
const OBSTACLE_SCAN_RADIUS = 2;
const OBSTACLE_TIME_HORIZON = 0.5;
const OBSTACLE_RADIUS = CELL / 2;
// Sentinel id for the static-obstacle "agent". Lower than any real entity id
// so the symmetry-break tiebreak in orcaHalfPlaneFor (selfId < otherId) is
// deterministic. Real ids start at 1.
const STATIC_OBSTACLE_ID = -1;

const ZERO: Vec2 = { x: 0, y: 0 };

// Module-level reusable maps to avoid per-tick allocation churn. Cleared
// at the top of each movementSystem call.
const prefVels = new Map<EntityId, Vec2>();
const selectedVels = new Map<EntityId, Vec2>();
const neighborScratch: EntityId[] = [];
const neighborSeen = new Set<EntityId>();
const unitNeighbors: Entity[] = [];

export function movementSystem(world: World, dt: number): void {
  prefVels.clear();
  selectedVels.clear();

  // PASS A: preferred velocity per unit. Honors the existing gating
  // semantics (combatHold, tank fire-lock, no-path, no-speed) — gated
  // units get prefVel = ZERO so they don't try to move.
  for (const e of world.entities.values()) {
    if (!isUnit(e)) continue;
    prefVels.set(e.id, computePreferredVelocity(e));
  }

  // PASS B: ORCA velocity selection. For each unit, gather neighbour
  // half-planes (using THIS tick's pos and PREVIOUS tick's vel for
  // neighbours — pass C writes vel) and solve for the velocity nearest
  // prefVel that satisfies them.
  for (const e of world.entities.values()) {
    if (!isUnit(e)) continue;
    const prefVel = prefVels.get(e.id) ?? ZERO;
    const maxSpeed = e.groupSpeed ?? e.speed ?? 0;
    if (maxSpeed <= 0) {
      selectedVels.set(e.id, { x: 0, y: 0 });
      continue;
    }
    collectUnitNeighbors(world, e);
    if (prefVel === ZERO && canStayPut(world, e)) {
      selectedVels.set(e.id, ZERO);
      continue;
    }
    const planes = buildHalfPlanes(world, e);
    const vel = solveOrca(prefVel, planes, maxSpeed);
    selectedVels.set(e.id, vel);
  }

  // PASS C: apply velocity, update facing, consume waypoints.
  for (const e of world.entities.values()) {
    if (!isUnit(e)) continue;
    const vel = selectedVels.get(e.id) ?? ZERO;
    e.vel = { x: vel.x, y: vel.y };

    const speedSq = vel.x * vel.x + vel.y * vel.y;
    if (speedSq >= 1e-6) {
      // Path waypoints are produced by A* and always sit on walkable cells,
      // so we don't gate on isCellBlocked here — units may legitimately
      // start INSIDE a footprint cell (workers spawning at a depot center)
      // and need to step out without the guard rejecting every motion. The
      // collision system separately rejects post-displacement landings on
      // blocked cells; movement keeps the path-driven trust model. Phase
      // 60-C will replace this freedom with ORCA-aware static-obstacle
      // discs that bend the velocity instead of clamping it.
      e.pos.x += vel.x * dt;
      e.pos.y += vel.y * dt;
      if (e.facing !== undefined) {
        e.facing = Math.atan2(vel.y, vel.x);
      }
      updateEntityInGrid(world, e);
    }

    // Waypoint consumption runs UNCONDITIONALLY (even when vel ≈ 0). The
    // arrival-oscillation gate in computePreferredVelocity zeroes prefVel
    // when we're already in arrival range; without consuming the waypoint
    // here the path would never empty and the unit would loop forever.
    if (e.path && e.path.length > 0) {
      const arrivalR = (e.radius ?? 8) + ARRIVAL_RADIUS_PADDING;
      const arrivalSq = arrivalR * arrivalR;
      while (e.path.length > 0) {
        const wp = e.path[0];
        const dx = wp.x - e.pos.x;
        const dy = wp.y - e.pos.y;
        if (dx * dx + dy * dy <= arrivalSq) {
          e.path.shift();
        } else break;
      }
    }

    // Phase 65: worker flee state is informational — alertResponseSystem
    // sets `flee=true` and a path; once the path empties (arrival or
    // failure), the flee mode ends so idleAutoGather can re-engage gathering
    // on the next tick. We DON'T modify movement behavior on flee — the
    // chosen path is the flee path, and movement walks it like any other.
    if (e.flee && (!e.path || e.path.length === 0)) {
      e.flee = false;
    }
  }

  // tick repath timers
  for (const [id, t] of repathTimer) {
    const nt = t - dt;
    if (nt <= 0) repathTimer.delete(id);
    else repathTimer.set(id, nt);
  }
}

// Compute the velocity the unit WANTS to take this tick before ORCA. Honors
// movement gates (combatHold, tank fire lock) by returning ZERO.
function computePreferredVelocity(e: Entity): Vec2 {
  if (!e.path || e.path.length === 0) return ZERO;
  if (e.combatHold) return ZERO;
  // Tanks rooted while their fire animation is playing. A fresh user move
  // command resets attackEffectMs (see commands.ts) so move-during-fire works
  // by overriding the lock rather than skipping it.
  if ((e.kind === 'tank' || e.kind === 'tank-light') && (e.attackEffectMs ?? 0) > 0) {
    return ZERO;
  }
  // Phase 58: groupSpeed overrides native speed for convoy moves.
  const speed = e.groupSpeed ?? e.speed;
  if (!speed) return ZERO;

  const wp = e.path[0];
  const dx = wp.x - e.pos.x;
  const dy = wp.y - e.pos.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-3) return ZERO;

  // Arrival oscillation prevention: when this is the LAST waypoint and we
  // are already inside the arrival radius, ramp prefVel to zero so we don't
  // overshoot and bounce back. PASS C's waypoint consumer will then drop
  // the path in the SAME tick.
  const arrivalR = (e.radius ?? 8) + ARRIVAL_RADIUS_PADDING;
  if (e.path.length === 1 && dist <= arrivalR) return ZERO;

  return { x: (dx / dist) * speed, y: (dy / dist) * speed };
}

// Query nearby units and turn each into a half-plane constraint for self.
// Uses PREVIOUS-tick velocities (from `e.vel`) — first tick post-spawn the
// neighbour appears stationary, which is a benign bootstrap (constraints
// converge as units start moving).
function buildHalfPlanes(world: World, e: Entity): HalfPlane[] {
  const planes: HalfPlane[] = [];
  const selfAgent: OrcaAgent = {
    pos: e.pos,
    vel: e.vel ?? ZERO,
    radius: e.radius ?? 8,
  };
  appendDynamicNeighborPlanes(e, selfAgent, planes);
  appendStaticObstaclePlanes(world, e, selfAgent, planes);
  return planes;
}

// Fills `unitNeighbors` with the distinct live units around `e`. Units near a
// bucket boundary come back from the grid once per bucket, hence the dedupe.
function collectUnitNeighbors(world: World, e: Entity): void {
  unitNeighbors.length = 0;
  neighborSeen.clear();
  queryRadius(world.spatialGrid, e.pos.x, e.pos.y, SENSE_RADIUS, neighborScratch);
  for (const nId of neighborScratch) {
    if (nId === e.id) continue;
    if (neighborSeen.has(nId)) continue;
    neighborSeen.add(nId);
    const n = world.entities.get(nId);
    if (!n || n.dead) continue;
    if (!isUnit(n)) continue;
    if (n.radius === undefined) continue;
    unitNeighbors.push(n);
  }
}

// A unit that wants to stand still, is standing still, and whose neighbours
// are all standing still and not touching it gets exactly ZERO out of the
// solver: every such plane already admits zero velocity. Skipping the plane
// build + LP for that case is most of the movement cost of an idle or
// holding army. Reads `unitNeighbors`, so collectUnitNeighbors must run first.
function canStayPut(world: World, e: Entity): boolean {
  if (e.vel && (e.vel.x !== 0 || e.vel.y !== 0)) return false;
  const radius = e.radius ?? 8;
  for (const n of unitNeighbors) {
    if (n.vel && (n.vel.x !== 0 || n.vel.y !== 0)) return false;
    const dx = n.pos.x - e.pos.x;
    const dy = n.pos.y - e.pos.y;
    const r = radius + (n.radius ?? 0);
    if (dx * dx + dy * dy <= r * r) return false;
  }
  const selfCell = pxToCell(e.pos);
  // Mirrors the self-cell exception in appendStaticObstaclePlanes.
  if (inBounds(selfCell.x, selfCell.y) && isCellBlocked(world, selfCell.x, selfCell.y)) {
    return true;
  }
  const r = radius + OBSTACLE_RADIUS;
  for (let dy = -OBSTACLE_SCAN_RADIUS; dy <= OBSTACLE_SCAN_RADIUS; dy++) {
    for (let dx = -OBSTACLE_SCAN_RADIUS; dx <= OBSTACLE_SCAN_RADIUS; dx++) {
      const cx = selfCell.x + dx;
      const cy = selfCell.y + dy;
      if (!inBounds(cx, cy)) continue;
      if (!isCellBlocked(world, cx, cy)) continue;
      const ox = cx * CELL + CELL / 2 - e.pos.x;
      const oy = cy * CELL + CELL / 2 - e.pos.y;
      if (ox * ox + oy * oy <= r * r) return false;
    }
  }
  return true;
}

function appendDynamicNeighborPlanes(
  e: Entity,
  selfAgent: OrcaAgent,
  planes: HalfPlane[],
): void {
  for (const n of unitNeighbors) {
    const otherAgent: OrcaAgent = {
      pos: n.pos,
      vel: n.vel ?? ZERO,
      radius: n.radius ?? 0,
    };
    // Pass ids so orcaHalfPlaneFor can break symmetry reciprocally in the
    // truly-degenerate case (exact position overlap AND zero relative
    // velocity — see orca.ts for the id-ordering tiebreak).
    const plane = orcaHalfPlaneFor(selfAgent, otherAgent, TIME_HORIZON, e.id, n.id);
    if (plane) planes.push(plane);
  }
}

// Phase 60-C: emit zero-velocity ORCA discs for blocked cells in a small
// window around the unit. Naturally bends the velocity around walls/water/
// building footprint without a hard collision clamp — same mechanism that
// keeps two units from overlapping, applied to terrain.
function appendStaticObstaclePlanes(
  world: World,
  e: Entity,
  selfAgent: OrcaAgent,
  planes: HalfPlane[],
): void {
  // Self-cell exception: when the unit currently sits in a blocked cell
  // (worker spawning on a supplyDepot footprint, or post-construction
  // displacement), the scan would emit a plane for ITS OWN CELL and the
  // resulting constraints would freeze it. The A* path leads back to a
  // walkable cell; once we step out, the static planes start binding
  // again. Without this exit hatch, gather/depot regression breaks.
  const selfCell = pxToCell(e.pos);
  if (
    inBounds(selfCell.x, selfCell.y) &&
    isCellBlocked(world, selfCell.x, selfCell.y)
  ) {
    return;
  }
  for (let dy = -OBSTACLE_SCAN_RADIUS; dy <= OBSTACLE_SCAN_RADIUS; dy++) {
    for (let dx = -OBSTACLE_SCAN_RADIUS; dx <= OBSTACLE_SCAN_RADIUS; dx++) {
      const cx = selfCell.x + dx;
      const cy = selfCell.y + dy;
      if (!inBounds(cx, cy)) continue;
      if (!isCellBlocked(world, cx, cy)) continue;
      // Treat the cell as a zero-velocity disc at its center. Reusing the
      // OrcaAgent shape lets us share orcaHalfPlaneFor with the dynamic
      // path; the obstacle never reads vel (always ZERO) and otherId is the
      // shared sentinel STATIC_OBSTACLE_ID.
      const obstacle: OrcaAgent = {
        pos: { x: cx * CELL + CELL / 2, y: cy * CELL + CELL / 2 },
        vel: ZERO,
        radius: OBSTACLE_RADIUS,
      };
      const plane = orcaHalfPlaneFor(
        selfAgent,
        obstacle,
        OBSTACLE_TIME_HORIZON,
        e.id,
        STATIC_OBSTACLE_ID,
      );
      if (plane) planes.push(plane);
    }
  }
}

export function requestPath(
  world: World,
  unit: Entity,
  target: Vec2,
  ignoreId: number = -1,
): boolean {
  const from = pxToCell(unit.pos);
  const to = pxToCell(target);
  // Phase 61: forward the unit's radius so A* refuses paths through corridors
  // narrower than this unit's footprint.
  const radius = unit.radius ?? 0;
  const path = findPath(world, from.x, from.y, to.x, to.y, ignoreId, radius);
  if (!path) {
    unit.path = null;
    return false;
  }
  unit.path = path;
  unit.pathTargetCell = { x: to.x, y: to.y };
  return true;
}

/**
 * Path for a ground-targeted command. A target inside a footprint (tactical
 * retreat aims at the CC centre) has no walkable neighbour, so plain A* would
 * flood to the visit cap and fail on every retry — path to the footprint's
 * edge instead.
 */
export function requestPathToPoint(world: World, unit: Entity, target: Vec2): boolean {
  const to = pxToCell(target);
  if (inBounds(to.x, to.y)) {
    const occupantId = world.occupancy[cellIndex(to.x, to.y)];
    const occupant = occupantId === -1 ? undefined : world.entities.get(occupantId);
    if (occupant) return requestPathAdjacent(world, unit, occupant);
  }
  return requestPath(world, unit, target);
}

/**
 * Path to a cell adjacent to the target entity (mineral node or building).
 * Returns true if a path was found.
 */
export function requestPathAdjacent(
  world: World,
  unit: Entity,
  target: Entity,
): boolean {
  const from = pxToCell(unit.pos);
  const adj = bestAdjacentCell(world, target, from);
  if (!adj) {
    unit.path = null;
    return false;
  }
  const radius = unit.radius ?? 0;
  const path = findPath(world, from.x, from.y, adj.x, adj.y, -1, radius);
  if (!path) {
    unit.path = null;
    return false;
  }
  unit.path = path;
  unit.pathTargetCell = adj;
  return true;
}

export function bestAdjacentCell(
  world: World,
  target: Entity,
  from: { x: number; y: number },
): { x: number; y: number } | null {
  if (target.cellX === undefined || target.cellY === undefined) return null;
  const w = target.sizeW ?? 1;
  const h = target.sizeH ?? 1;
  const cells: Array<{ x: number; y: number }> = [];
  // Perimeter ring
  for (let x = target.cellX - 1; x <= target.cellX + w; x++) {
    cells.push({ x, y: target.cellY - 1 });
    cells.push({ x, y: target.cellY + h });
  }
  for (let y = target.cellY; y < target.cellY + h; y++) {
    cells.push({ x: target.cellX - 1, y });
    cells.push({ x: target.cellX + w, y });
  }
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  for (const c of cells) {
    if (!inBounds(c.x, c.y)) continue;
    if (isCellBlocked(world, c.x, c.y)) continue;
    const dx = c.x - from.x;
    const dy = c.y - from.y;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

export function shouldRepath(id: number): boolean {
  if (repathTimer.has(id)) return false;
  repathTimer.set(id, REPATH_INTERVAL);
  return true;
}

// Test hook: clear shared repath throttle state between scenarios.
export function resetRepathTimers(): void {
  repathTimer.clear();
}

// Drop one unit's repath cooldown — user-issued commands skip the throttle so
// rapid right-clicks feel instant. Auto-systems (combat re-target, tactical)
// stay throttled to bound their A* spam.
export function clearRepathTimer(id: number): void {
  repathTimer.delete(id);
}

function isUnit(e: Entity): boolean {
  return (
    e.kind === 'worker' ||
    e.kind === 'marine' ||
    e.kind === 'tank' ||
    e.kind === 'tank-light' ||
    e.kind === 'medic' ||
    e.kind === 'enemyDummy'
  );
}
