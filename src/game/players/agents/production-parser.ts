import type { BuildingKind, UnitKind } from '../../../types';
import { BUILDING_DEFS, UNIT_PRODUCTION } from '../../balance';
import {
  MILITARY_KINDS,
  PRODUCER_KINDS,
  cellCenterPx,
  centerCell,
  chebyshev,
  type Cell,
} from '../prompts/geometry';
import { MAX_QUEUE_DEPTH } from '../prompts/production-prompt';
import type { AICommand, GameView, ViewEntity } from '../types';

import { asCellPair, asInt, commandList, extractJson, isRecord } from './json-extract';

const MAX_PRODUCE_COUNT = 30;
const IDLE_WORKER_BONUS_CELLS = 10;

export interface ParsedReply {
  readonly commands: readonly AICommand[];
  readonly feedback: readonly string[];
  readonly parseError?: string;
}

interface Budget {
  minerals: number;
  gas: number;
}

interface State {
  readonly view: GameView;
  readonly budget: Budget;
  readonly queued: Map<number, number>;
  readonly usedWorkers: Set<number>;
  readonly commands: AICommand[];
  readonly feedback: string[];
}

function isUnitKind(s: string): s is UnitKind {
  return Object.prototype.hasOwnProperty.call(UNIT_PRODUCTION, s);
}

function isBuildingKind(s: string): s is BuildingKind {
  return Object.prototype.hasOwnProperty.call(BUILDING_DEFS, s);
}

// Expands the production agent's intent-level reply (unit counts, node ids,
// cells) into engine commands: picks producers by queue depth, picks the
// builder, tracks the bank across the reply, and reports what it had to drop.
export function parseProductionReply(raw: string, view: GameView): ParsedReply {
  const json = extractJson(raw);
  if (!json.ok) return { commands: [], feedback: [json.reason], parseError: json.reason };
  const items = commandList(json.value);
  if (items === null) {
    const reason = 'reply must be a JSON array of commands';
    return { commands: [], feedback: [reason], parseError: reason };
  }
  const state: State = {
    view,
    budget: { minerals: view.resources.minerals, gas: view.resources.gas },
    queued: new Map(),
    usedWorkers: new Set(),
    commands: [],
    feedback: [],
  };
  for (const item of items) applyItem(item, state);
  return { commands: state.commands, feedback: state.feedback };
}

function applyItem(item: unknown, s: State): void {
  if (!isRecord(item) || typeof item.type !== 'string') {
    s.feedback.push('a command was not an object with a "type"');
    return;
  }
  switch (item.type) {
    case 'produce':
      return applyProduce(item, s);
    case 'build':
      return applyBuild(item, s);
    case 'setRally':
      return applySetRally(item, s);
    case 'cancel':
      return applyCancel(item, s);
    case 'move':
    case 'attack':
    case 'attackMove':
      s.feedback.push(`${item.type}: production cannot move units; the combat agent commands the army`);
      return;
    case 'gather':
      s.feedback.push('gather: not needed, idle workers start mining on their own');
      return;
    default:
      s.feedback.push(`unknown command type "${item.type}"`);
  }
}

function pay(budget: Budget, minerals: number, gas: number): boolean {
  if (budget.minerals < minerals || budget.gas < gas) return false;
  budget.minerals -= minerals;
  budget.gas -= gas;
  return true;
}

function applyProduce(item: Record<string, unknown>, s: State): void {
  const unit = typeof item.unit === 'string' ? item.unit : '';
  const def = isUnitKind(unit) ? UNIT_PRODUCTION[unit] : undefined;
  if (!isUnitKind(unit) || !def) {
    s.feedback.push(`produce: unknown unit "${unit}"`);
    return;
  }
  const want = Math.min(MAX_PRODUCE_COUNT, Math.max(1, asInt(item.count) ?? 1));
  const pinned = asInt(item.buildingId);
  const producers = s.view.myEntities.filter(
    (e) =>
      e.kind === def.producer &&
      !e.underConstruction &&
      PRODUCER_KINDS.has(e.kind) &&
      (pinned === null || e.id === pinned),
  );
  if (producers.length === 0) {
    s.feedback.push(`produce ${unit}: no finished ${def.producer}${pinned !== null ? ` #${pinned}` : ''}`);
    return;
  }
  const load = (e: ViewEntity): number => (e.queueLength ?? 0) + (s.queued.get(e.id) ?? 0);
  let made = 0;
  let stop = '';
  while (made < want) {
    let pick: ViewEntity | null = null;
    for (const p of producers) {
      if (load(p) >= MAX_QUEUE_DEPTH) continue;
      if (pick === null || load(p) < load(pick) || (load(p) === load(pick) && p.id < pick.id)) {
        pick = p;
      }
    }
    if (pick === null) {
      stop = `every ${def.producer} queue is full (max ${MAX_QUEUE_DEPTH})`;
      break;
    }
    if (!pay(s.budget, def.cost, def.gasCost ?? 0)) {
      stop = s.budget.minerals < def.cost ? 'not enough minerals' : 'not enough gas';
      break;
    }
    s.queued.set(pick.id, (s.queued.get(pick.id) ?? 0) + 1);
    s.commands.push({ type: 'produce', buildingId: pick.id, unit });
    made++;
  }
  // A partly filled request against full queues is the cap doing its job, not
  // a mistake worth a line of the next prompt; a bank shortfall always is.
  const queuesFull = stop.includes('queue is full');
  if (made < want && (made === 0 || !queuesFull)) {
    s.feedback.push(`produce ${unit} x${want}: queued ${made}, ${stop}`);
  }
}

function resolveBuildCell(
  item: Record<string, unknown>,
  kind: BuildingKind,
  s: State,
): Cell | string {
  if (kind === 'supplyDepot' || kind === 'refinery') {
    const hostKind = kind === 'supplyDepot' ? 'mineralNode' : 'gasGeyser';
    const nodeId = asInt(item.nodeId);
    if (nodeId !== null) {
      const node = s.view.visibleResources.find((e) => e.id === nodeId);
      if (!node || node.kind !== hostKind) return `build ${kind}: #${nodeId} is not a ${hostKind}`;
      if (node.cellX === undefined || node.cellY === undefined) {
        return `build ${kind}: node #${nodeId} has no cell`;
      }
      return { cellX: node.cellX, cellY: node.cellY };
    }
    return asCellPair(item.cell) ?? asCellPair(item) ?? `build ${kind}: give "nodeId" from the Buildable list`;
  }
  const cell = asCellPair(item.cell) ?? asCellPair(item);
  if (cell === null) return `build ${kind}: give "cell": [x, y] from the Buildable list`;
  const def = BUILDING_DEFS[kind];
  const probe = s.view.isFootprintFree;
  if (probe && !probe(cell.cellX, cell.cellY, def.w, def.h)) {
    return `build ${kind} at [${cell.cellX},${cell.cellY}]: ground is blocked; use a listed cell`;
  }
  return cell;
}

function pickBuilder(target: Cell, s: State): ViewEntity | null {
  const cellPx = s.view.mapInfo.cellPx;
  let best: ViewEntity | null = null;
  let bestScore = Infinity;
  for (const w of s.view.myEntities) {
    if (w.kind !== 'worker' || w.commandType === 'build' || s.usedWorkers.has(w.id)) continue;
    const dist = chebyshev(centerCell(w, cellPx), target);
    const score = w.commandType === undefined ? dist - IDLE_WORKER_BONUS_CELLS : dist;
    if (score < bestScore || (score === bestScore && best !== null && w.id < best.id)) {
      best = w;
      bestScore = score;
    }
  }
  return best;
}

function applyBuild(item: Record<string, unknown>, s: State): void {
  const kind = typeof item.building === 'string' ? item.building : '';
  if (!isBuildingKind(kind)) {
    s.feedback.push(`build: unknown building "${kind}"`);
    return;
  }
  const cell = resolveBuildCell(item, kind, s);
  if (typeof cell === 'string') {
    s.feedback.push(cell);
    return;
  }
  const def = BUILDING_DEFS[kind];
  if (s.budget.minerals < def.cost || s.budget.gas < (def.gasCost ?? 0)) {
    s.feedback.push(`build ${kind}: cannot afford ${def.cost}M${def.gasCost ? `+${def.gasCost}G` : ''} after earlier commands`);
    return;
  }
  const worker = pickBuilder(cell, s);
  if (worker === null) {
    s.feedback.push(`build ${kind}: no free worker`);
    return;
  }
  pay(s.budget, def.cost, def.gasCost ?? 0);
  s.usedWorkers.add(worker.id);
  s.commands.push({
    type: 'build',
    workerId: worker.id,
    building: kind,
    cellX: cell.cellX,
    cellY: cell.cellY,
  });
}

function ownedBuilding(id: number | null, s: State): ViewEntity | null {
  if (id === null) return null;
  const e = s.view.myEntities.find((x) => x.id === id);
  if (!e || MILITARY_KINDS.has(e.kind) || e.kind === 'worker') return null;
  return e;
}

function applySetRally(item: Record<string, unknown>, s: State): void {
  const b = ownedBuilding(asInt(item.buildingId), s);
  const cell = asCellPair(item.cell);
  if (b === null || cell === null) {
    s.feedback.push('setRally: needs "buildingId" of your building and "cell": [x, y]');
    return;
  }
  s.commands.push({
    type: 'setRally',
    buildingId: b.id,
    pos: cellCenterPx(cell, s.view.mapInfo.cellPx),
  });
}

function applyCancel(item: Record<string, unknown>, s: State): void {
  const b = ownedBuilding(asInt(item.buildingId) ?? asInt(item.entityId), s);
  if (b === null) {
    s.feedback.push('cancel: needs "buildingId" of your building (removes its last queued unit)');
    return;
  }
  s.commands.push({ type: 'cancel', entityId: b.id });
}
