import { CELL, type BuildingKind, type Command, type Entity, type EntityId, type UnitKind, type Vec2 } from '../types';
import type { UIAction } from '../render/ui';
import {
  BUILDING_DEFS,
  canBuildingProduceUnits,
  UNIT_PRODUCTION,
  type ProductionDef,
} from './balance';
import { minSpeed } from './convoy';
import { displaceUnitsFromFootprint } from './displacement';
import { spawnBuilding } from './entities';
import { assignFormationSlots } from './formation';
import type { Game } from './loop';
import {
  canPlaceRefinery,
  canPlaceSupplyDepot,
  unclaimedGeyserAt,
  unclaimedMineralNodeAt,
} from './placement';
import { pickEntityAt } from './selection';
import { clearRepathTimer } from './systems/movement';
import { cellToPx, inBounds, isCellBlocked, pxToCell, type World } from './world';

// Re-export for downstream consumers (renderer, tests) that imported these from './commands'.
export { canPlaceRefinery, canPlaceSupplyDepot, unclaimedGeyserAt, unclaimedMineralNodeAt };

const CLAMP_SEARCH_RADIUS = 10;

export type ExtendedUIAction =
  | UIAction
  | { type: 'confirmPlacement'; x: number; y: number };

export function issueRightClick(
  game: Game,
  wx: number,
  wy: number,
  shift: boolean,
): void {
  const { world } = game;
  const target = pickEntityAt(world, wx, wy);
  const clampedClick = clampMoveTargetToWalkable(world, { x: wx, y: wy });

  // Pass 1: per-unit command resolution. Cache results so we don't re-run
  // chooseUnitCommand twice. Buildings get rally-point handling inline since
  // formation only applies to units.
  const unitCommands: Array<{ unit: Entity; cmd: Command }> = [];
  for (const id of world.selection) {
    const e = world.entities.get(id);
    if (!e || e.team !== 'player') continue;
    if (isUnit(e)) {
      const cmd = chooseUnitCommand(world, e, target, wx, wy, shift);
      unitCommands.push({ unit: e, cmd });
    } else if (isBuilding(e) && canBuildingProduceUnits(e.kind)) {
      e.rallyPoint = { x: wx, y: wy };
    }
  }

  // Pass 2: formation + Phase 58 convoy speed only when ≥2 ground-targeted
  // (move/attackMove) units are selected. Entity-targeted commands bypass.
  const formationUnits = unitCommands
    .filter(({ cmd }) => cmd.type === 'move' || cmd.type === 'attackMove')
    .map(({ unit }) => unit);
  const slots = formationUnits.length >= 2 ? assignFormationSlots(world, formationUnits, clampedClick) : null;
  const groupSpeed = formationUnits.length >= 2 ? minSpeed(formationUnits) : undefined;

  // Pass 3: assign commands. Slot lookup substitutes cmd.target when applicable;
  // reset block (path, attackTargetId, attackEffectMs, groupSpeed) runs for all.
  for (const { unit, cmd } of unitCommands) {
    unit.command = withFormationTarget(cmd, slots, unit.id);
    unit.path = null;
    unit.attackTargetId = null;
    // User-issued command overrides the tank attack-anim root, so a fresh
    // move beats the in-progress fire window.
    unit.attackEffectMs = 0;
    unit.groupSpeed = slots?.has(unit.id) ? groupSpeed : undefined;
    clearRepathTimer(unit.id);
  }
}

export function issueAttackModeClick(
  game: Game,
  wx: number,
  wy: number,
): void {
  const { world } = game;
  const target = pickEntityAt(world, wx, wy);
  const cmd = chooseAttackModeCommand(world, target, wx, wy);
  const clampedClick = clampMoveTargetToWalkable(world, { x: wx, y: wy });

  // Gather player units first so we know the formation set before mutating.
  const units: Entity[] = [];
  for (const id of world.selection) {
    const e = world.entities.get(id);
    if (!e || e.team !== 'player') continue;
    if (!isUnit(e)) continue;
    units.push(e);
  }

  const useFormation = cmd.type === 'attackMove' && units.length >= 2;
  const slots = useFormation ? assignFormationSlots(world, units, clampedClick) : null;
  const groupSpeed = useFormation ? minSpeed(units) : undefined;

  for (const e of units) {
    e.command = withFormationTarget(cmd, slots, e.id);
    e.path = null;
    e.attackTargetId = null;
    e.attackEffectMs = 0;
    e.groupSpeed = slots?.has(e.id) ? groupSpeed : undefined;
    clearRepathTimer(e.id);
  }
}

/**
 * If `slots` holds an entry for `unitId` AND `cmd` is a ground-targeted move
 * (move / attackMove), returns a new Command with cmd.target replaced by the
 * formation slot. Otherwise returns `cmd` unchanged.
 */
function withFormationTarget(
  cmd: Command,
  slots: Map<EntityId, Vec2> | null,
  unitId: EntityId,
): Command {
  if (!slots) return cmd;
  const slot = slots.get(unitId);
  if (!slot) return cmd;
  if (cmd.type === 'move') return { type: 'move', target: slot };
  if (cmd.type === 'attackMove') return { type: 'attackMove', target: slot };
  return cmd;
}

export function chooseAttackModeCommand(
  world: World,
  target: Entity | null,
  wx: number,
  wy: number,
): Command {
  if (target && isHostileTarget(target)) {
    return { type: 'attack', targetId: target.id };
  }
  return { type: 'attackMove', target: clampMoveTargetToWalkable(world, { x: wx, y: wy }) };
}

export function tryEnterAttackMode(world: World): boolean {
  if (world.placement) return false;
  if (world.selection.size === 0) return false;
  world.attackMode = true;
  return true;
}

export function exitAttackMode(world: World): void {
  world.attackMode = false;
}

function isHostileTarget(target: Entity): boolean {
  if (target.kind === 'mineralNode' || target.kind === 'gasGeyser') return false;
  return target.team === 'enemy';
}

export function issueUIAction(game: Game, action: ExtendedUIAction): void {
  const { world } = game;
  switch (action.type) {
    case 'produce': {
      const def = UNIT_PRODUCTION[action.unit];
      if (!def) return;
      const target = firstSelectedProducer(world, def);
      if (!target) return;
      enqueueProductionOn(world, target, action.unit);
      return;
    }
    case 'beginPlace': {
      world.placement = { team: 'player', buildingKind: action.building };
      world.attackMode = false;
      return;
    }
    case 'cancelPlacement': {
      world.placement = null;
      return;
    }
    case 'confirmPlacement': {
      if (!world.placement) return;
      const kind = world.placement.buildingKind;
      const def = BUILDING_DEFS[kind];
      const clickCellX = Math.floor(action.x / CELL);
      const clickCellY = Math.floor(action.y / CELL);

      let cellX: number;
      let cellY: number;
      let claimedGeyser: Entity | null = null;
      let claimedMineralNode: Entity | null = null;
      if (kind === 'refinery') {
        const geyser = unclaimedGeyserAt(world, clickCellX, clickCellY);
        if (!geyser) return;
        // Refinery 5×5 footprint snaps onto the geyser's 5×5 footprint exactly.
        cellX = geyser.cellX!;
        cellY = geyser.cellY!;
        if (!canPlaceRefinery(world, cellX, cellY, geyser.id)) return;
        claimedGeyser = geyser;
      } else if (kind === 'supplyDepot') {
        const node = unclaimedMineralNodeAt(world, clickCellX, clickCellY);
        if (!node) return;
        // SupplyDepot 5×5 footprint snaps onto the mineralNode's 5×5 footprint exactly.
        cellX = node.cellX!;
        cellY = node.cellY!;
        if (!canPlaceSupplyDepot(world, cellX, cellY, node.id)) return;
        claimedMineralNode = node;
      } else {
        cellX = clickCellX - Math.floor(def.w / 2);
        cellY = clickCellY - Math.floor(def.h / 2);
        if (!canPlace(world, cellX, cellY, def.w, def.h)) return;
      }

      if (world.resources.player < def.cost) return;
      const gasCost = def.gasCost ?? 0;
      if (gasCost > 0 && world.gas.player < gasCost) return;
      const worker = firstSelectedWorker(world);
      if (!worker) return;
      world.resources.player -= def.cost;
      if (gasCost > 0) world.gas.player -= gasCost;
      const site = spawnBuilding(world, kind, 'player', cellX, cellY, false);
      if (claimedGeyser) {
        claimedGeyser.refineryId = site.id;
        site.geyserId = claimedGeyser.id;
      }
      if (claimedMineralNode) {
        claimedMineralNode.depotId = site.id;
        site.mineralNodeId = claimedMineralNode.id;
      }
      // Displace before assigning worker.command so a worker inside the footprint
      // is teleported out, then immediately given its build command.
      displaceUnitsFromFootprint(world, cellX, cellY, def.w, def.h);
      worker.command = { type: 'build', buildingId: site.id };
      worker.path = null;
      worker.attackTargetId = null;
      world.placement = null;
      return;
    }
  }
}

export function canPlace(
  world: World,
  cellX: number,
  cellY: number,
  w: number,
  h: number,
): boolean {
  for (let y = cellY; y < cellY + h; y++) {
    for (let x = cellX; x < cellX + w; x++) {
      if (isCellBlocked(world, x, y)) return false;
    }
  }
  return true;
}

function firstSelectedProducer(world: World, def: ProductionDef): Entity | null {
  for (const id of world.selection) {
    const e = world.entities.get(id);
    if (!e) continue;
    if (e.kind === def.producer && e.team === 'player' && !e.underConstruction) {
      return e;
    }
  }
  return null;
}

export function firstSelectedWorker(world: World): Entity | null {
  for (const id of world.selection) {
    const e = world.entities.get(id);
    if (!e) continue;
    if (e.kind === 'worker' && e.team === 'player') return e;
  }
  return null;
}

/**
 * Queues one unit on the given producer if resources allow. Returns whether queued.
 * Shared by button-click (single-target) and hotkey (multi-target) paths.
 */
export function enqueueProductionOn(
  world: World,
  producer: Entity,
  unit: UnitKind,
): boolean {
  const def = UNIT_PRODUCTION[unit];
  if (!def) return false;
  if (producer.kind !== def.producer) return false;
  if (producer.team !== 'player') return false;
  if (producer.underConstruction) return false;
  if (world.resources.player < def.cost) return false;
  const gasCost = def.gasCost ?? 0;
  if (gasCost > 0 && world.gas.player < gasCost) return false;
  world.resources.player -= def.cost;
  if (gasCost > 0) world.gas.player -= gasCost;
  producer.productionQueue!.push({
    produces: unit,
    totalSeconds: def.seconds,
    remainingSeconds: def.seconds,
  });
  return true;
}

/**
 * Hotkey path: queues `unit` on every selected matching producer (player team, completed).
 * Resource gating is per-target via enqueueProductionOn — once funds run out the rest no-op.
 */
export function enqueueProductionOnAllSelected(world: World, unit: UnitKind): void {
  const def = UNIT_PRODUCTION[unit];
  if (!def) return;
  for (const id of world.selection) {
    const e = world.entities.get(id);
    if (!e) continue;
    if (e.kind !== def.producer) continue;
    if (e.team !== 'player') continue;
    if (e.underConstruction) continue;
    enqueueProductionOn(world, e, unit);
  }
}

/**
 * Hotkey path: enter placement mode only if a player Worker is selected.
 * Mirrors the UI's button-visibility gate used by the click path.
 */
export function beginPlacementForWorker(world: World, building: BuildingKind): boolean {
  if (!firstSelectedWorker(world)) return false;
  world.placement = { team: 'player', buildingKind: building };
  world.attackMode = false;
  return true;
}

export function selectionHasAnyUnit(world: World): boolean {
  for (const id of world.selection) {
    const e = world.entities.get(id);
    if (!e) continue;
    if (e.team !== 'player') continue;
    if (isUnit(e)) return true;
  }
  return false;
}

/**
 * Wipes all in-progress activity on a unit (command, path, gather sub-state, attack target).
 * Mineral payload (`carrying`) is preserved — Stop shouldn't dump resources.
 */
export function stopUnit(unit: Entity): void {
  unit.command = null;
  unit.path = null;
  unit.pathTargetCell = null;
  unit.attackTargetId = null;
  unit.groupSpeed = undefined;
  unit.gatherSubState = undefined;
  unit.gatherTimer = 0;
  unit.gatherNodeId = null;
  unit.gatherHomeId = null;
}

export function stopAllSelectedUnits(world: World): void {
  for (const id of world.selection) {
    const e = world.entities.get(id);
    if (!e) continue;
    if (e.team !== 'player') continue;
    if (!isUnit(e)) continue;
    stopUnit(e);
  }
}

/**
 * Pops one item from the END of the building's queue and refunds its cost
 * (SC convention). No-op if queue empty. Returns whether an item was canceled.
 */
export function cancelLastProduction(world: World, building: Entity): boolean {
  if (!building.productionQueue || building.productionQueue.length === 0) return false;
  const popped = building.productionQueue.pop();
  if (!popped) return false;
  const def = UNIT_PRODUCTION[popped.produces];
  if (def) {
    world.resources[building.team] += def.cost;
    if (def.gasCost) world.gas[building.team] += def.gasCost;
  }
  return true;
}

export function cancelLastProductionOnAllSelected(world: World): void {
  for (const id of world.selection) {
    const e = world.entities.get(id);
    if (!e) continue;
    if (e.team !== 'player') continue;
    if (!isBuilding(e)) continue;
    cancelLastProduction(world, e);
  }
}

export function chooseUnitCommand(
  world: World,
  unit: Entity,
  target: Entity | null,
  wx: number,
  wy: number,
  shift: boolean,
): Command {
  if (target) {
    if (target.team !== unit.team && target.team !== 'neutral') {
      if (unit.attackRange === undefined) {
        return {
          type: 'move',
          target: clampMoveTargetToWalkable(world, { x: target.pos.x, y: target.pos.y }),
        };
      }
      return { type: 'attack', targetId: target.id };
    }
    // Under-construction allied building must be checked before the
    // mineralNode/supplyDepot gather branch, otherwise an in-progress depot
    // (or refinery) traps workers in a gather command instead of resuming the
    // build.
    if (
      isBuilding(target) &&
      target.team === unit.team &&
      target.underConstruction &&
      unit.kind === 'worker'
    ) {
      return { type: 'build', buildingId: target.id };
    }
    if (
      (target.kind === 'mineralNode' || target.kind === 'supplyDepot') &&
      unit.kind === 'worker'
    ) {
      return { type: 'gather', nodeId: target.id };
    }
  }
  if (shift && unit.attackRange !== undefined) {
    return { type: 'attackMove', target: clampMoveTargetToWalkable(world, { x: wx, y: wy }) };
  }
  return { type: 'move', target: clampMoveTargetToWalkable(world, { x: wx, y: wy }) };
}

/**
 * If the target world position falls in a blocked cell (mineral / building),
 * snap to the center of the nearest walkable cell within CLAMP_SEARCH_RADIUS
 * (Chebyshev rings, Euclidean tie-break). Walkable input is returned as-is.
 */
export function clampMoveTargetToWalkable(world: World, pos: Vec2): Vec2 {
  const cell = pxToCell(pos);
  if (inBounds(cell.x, cell.y) && !isCellBlocked(world, cell.x, cell.y)) {
    return pos;
  }
  for (let r = 1; r <= CLAMP_SEARCH_RADIUS; r++) {
    const ring = collectRing(cell.x, cell.y, r);
    let best: { x: number; y: number } | null = null;
    let bestD = Infinity;
    for (const c of ring) {
      if (!inBounds(c.x, c.y)) continue;
      if (isCellBlocked(world, c.x, c.y)) continue;
      const center = cellToPx(c.x, c.y);
      const dx = center.x - pos.x;
      const dy = center.y - pos.y;
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        best = c;
        bestD = d;
      }
    }
    if (best) return cellToPx(best.x, best.y);
  }
  return pos;
}

function collectRing(cx: number, cy: number, r: number): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (let x = cx - r; x <= cx + r; x++) {
    out.push({ x, y: cy - r });
    out.push({ x, y: cy + r });
  }
  for (let y = cy - r + 1; y <= cy + r - 1; y++) {
    out.push({ x: cx - r, y });
    out.push({ x: cx + r, y });
  }
  return out;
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

function isBuilding(e: Entity): e is Entity & { kind: BuildingKind } {
  return (
    e.kind === 'commandCenter' ||
    e.kind === 'barracks' ||
    e.kind === 'turret' ||
    e.kind === 'refinery' ||
    e.kind === 'factory' ||
    e.kind === 'supplyDepot'
  );
}
