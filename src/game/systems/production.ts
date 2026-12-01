import type { Entity, EntityId, Vec2 } from '../../types';
import { spawnUnit } from '../entities';
import { CELL } from '../../types';
import { clampMoveTargetToWalkable } from '../commands';
import {
  cellIndex,
  inBounds,
  isCellBlocked,
  pxToCell,
  type World,
} from '../world';

// Phase 68-D Item 2: max Manhattan distance (cells) from a producing CC out to
// a candidate gather node when auto-assigning a freshly produced worker. 20
// cells matches production.md's "own base" rule — anything further is "not
// this CC's economic territory" and the worker idles instead of cross-mapping.
const AUTO_ASSIGN_MAX_CELLS = 20;

// Saturation ceiling per node — matches production-prompt-callouts.WORKERS_PER_DEPOT.
// Below this, nodes are treated as equally desirable for the purpose of
// auto-assign (distance tie-breaks). At/above the cap a node falls out of
// contention so workers don't pile past saturation. Inlined here (not imported)
// to keep this hot path independent of the prompt module.
const NODE_SATURATION_CAP = 6;

export function productionSystem(world: World, dt: number): void {
  for (const e of world.entities.values()) {
    if (!e.productionQueue || e.productionQueue.length === 0) continue;
    if (e.underConstruction) continue;
    const head = e.productionQueue[0];
    head.remainingSeconds -= dt;
    if (head.remainingSeconds <= 0) {
      const spawnAt = findSpawnCell(world, e);
      if (!spawnAt) {
        // Hold at 0 until space opens up
        head.remainingSeconds = 0;
        continue;
      }
      const unit = spawnUnit(world, head.produces, e.team, spawnAt);
      if (e.rallyPoint) {
        unit.command = chooseRallyCommand(world, unit, e.rallyPoint);
      } else if (
        e.kind === 'commandCenter' &&
        unit.kind === 'worker'
      ) {
        // Phase 68-D Item 2: rally-less CC produces a worker → auto-assign
        // to the LEAST-SATURATED own-team mineralNode within reach. Prevents
        // 40 workers stacking on one node when LLM never sets rallies. Skipped
        // when rallyPoint IS set so explicit Production-agent rallies remain
        // authoritative (per advisor: conservative interpretation).
        const target = pickLeastSaturatedNode(world, e, unit.team);
        if (target !== null) {
          unit.command = { type: 'gather', nodeId: target };
        }
      }
      e.productionQueue.shift();
    }
  }
}

interface NodeBalance {
  readonly nodeId: EntityId;
  readonly assigned: number;
  readonly distCells: number;
}

// Phase 68-D Item 2: pick the least-saturated own-team gatherable mineralNode
// within AUTO_ASSIGN_MAX_CELLS Manhattan cells of the producing CC.
//
// Sort key — saturation-clamp: nodes whose assigned worker count is BELOW
// NODE_SATURATION_CAP (6) are treated as equally desirable and tie-broken by
// distance to the producing CC (closer wins). Only when a node hits the cap
// does it fall behind sub-cap nodes. This matches the prompt's "6 = ceiling"
// mental model:
//   - 5 fresh workers from a CC with one node at 3 / one at 0 — both stay
//     under cap throughout, so distance wins all 5 spawns. The empty node
//     fills to 5 (still under cap) instead of oscillating.
//   - The moment a node DOES hit 6, alternatives become strictly preferred.
//
// Returns null when no node is in range (prefer idle over cross-map walk).
function pickLeastSaturatedNode(
  world: World,
  cc: Entity,
  team: 'player' | 'enemy' | 'neutral',
): EntityId | null {
  if (cc.cellX === undefined || cc.cellY === undefined) return null;
  const ccx = cc.cellX;
  const ccy = cc.cellY;
  const candidates: NodeBalance[] = [];
  for (const e of world.entities.values()) {
    if (e.kind !== 'mineralNode') continue;
    if ((e.remaining ?? 0) <= 0) continue;
    if (e.depotId === null || e.depotId === undefined) continue;
    const depot = world.entities.get(e.depotId);
    if (!depot || depot.dead) continue;
    if (depot.kind !== 'supplyDepot') continue;
    if (depot.underConstruction) continue;
    if (depot.team !== team) continue;
    const nx = e.cellX ?? Math.floor(e.pos.x / CELL);
    const ny = e.cellY ?? Math.floor(e.pos.y / CELL);
    const d = Math.abs(nx - ccx) + Math.abs(ny - ccy);
    if (d > AUTO_ASSIGN_MAX_CELLS) continue;
    candidates.push({
      nodeId: e.id,
      assigned: countAssignedWorkers(world, e.id, team),
      distCells: d,
    });
  }
  if (candidates.length === 0) return null;
  // Saturation-step: nodes below NODE_SATURATION_CAP are TIED on the first
  // key (saturatedFlag = 0); only nodes at/above the cap are demoted. So
  // among sub-cap nodes the closer-CC tie-break wins every time, which in
  // playtest meant fresh workers actually flow to the empty node instead of
  // ping-ponging. A node that hits the cap drops out of contention until
  // the alternative ALSO caps, at which point both are saturated and the
  // closer one wins again.
  candidates.sort((a, b) => {
    const aFlag = a.assigned >= NODE_SATURATION_CAP ? 1 : 0;
    const bFlag = b.assigned >= NODE_SATURATION_CAP ? 1 : 0;
    if (aFlag !== bFlag) return aFlag - bFlag;
    return a.distCells - b.distCells;
  });
  return candidates[0].nodeId;
}

// Counts own-team workers currently assigned to `nodeId` — either via a live
// gather command OR via a stale gatherNodeId left by gather state machine
// (covers in-flight workers that have `command={type:gather,nodeId:N}` AND
// workers with `gatherNodeId: N` but command may be transient).
function countAssignedWorkers(
  world: World,
  nodeId: EntityId,
  team: 'player' | 'enemy' | 'neutral',
): number {
  let n = 0;
  for (const e of world.entities.values()) {
    if (e.kind !== 'worker') continue;
    if (e.team !== team) continue;
    if (e.dead) continue;
    if (e.gatherNodeId === nodeId) {
      n += 1;
      continue;
    }
    if (e.command && e.command.type === 'gather' && e.command.nodeId === nodeId) {
      n += 1;
    }
  }
  return n;
}

function chooseRallyCommand(
  world: World,
  unit: Entity,
  rally: Vec2,
):
  | { type: 'move'; target: Vec2 }
  | { type: 'gather'; nodeId: EntityId } {
  const cell = pxToCell(rally);
  const occupantId = cellOccupant(world, cell.x, cell.y);
  const occupant = occupantId !== null ? world.entities.get(occupantId) : null;

  // SupplyDepot occupies the same cells as its host mineralNode and overwrites
  // the occupancy index, so the rally check must accept it too — gather.ts
  // resolves the depot to its underlying mineralNode internally.
  if (
    occupant &&
    unit.kind === 'worker' &&
    (occupant.kind === 'mineralNode' || occupant.kind === 'supplyDepot')
  ) {
    return { type: 'gather', nodeId: occupant.id };
  }
  if (occupant) {
    return {
      type: 'move',
      target: clampMoveTargetToWalkable(world, { x: rally.x, y: rally.y }),
    };
  }
  return { type: 'move', target: { ...rally } };
}

function cellOccupant(world: World, cx: number, cy: number): EntityId | null {
  if (!inBounds(cx, cy)) return null;
  const id = world.occupancy[cellIndex(cx, cy)];
  return id === -1 ? null : id;
}

function findSpawnCell(world: World, building: Entity): Vec2 | null {
  if (
    building.cellX === undefined ||
    building.cellY === undefined ||
    !building.sizeW ||
    !building.sizeH
  ) {
    return null;
  }
  const candidates: Array<{ x: number; y: number }> = [];
  for (
    let x = building.cellX - 1;
    x <= building.cellX + building.sizeW;
    x++
  ) {
    candidates.push({ x, y: building.cellY + building.sizeH });
    candidates.push({ x, y: building.cellY - 1 });
  }
  for (let y = building.cellY; y < building.cellY + building.sizeH; y++) {
    candidates.push({ x: building.cellX - 1, y });
    candidates.push({ x: building.cellX + building.sizeW, y });
  }
  for (const c of candidates) {
    if (!isCellBlocked(world, c.x, c.y)) {
      return { x: c.x * CELL + CELL / 2, y: c.y * CELL + CELL / 2 };
    }
  }
  return null;
}
