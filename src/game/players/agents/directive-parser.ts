import { factoriesSustained } from '../prompts/costs';
import { cellCenterPx, type Cell } from '../prompts/geometry';
import type { GameView } from '../types';

import { asCellPair, extractJson, isRecord } from './json-extract';
import type {
  ArmyGoal,
  ArmyTarget,
  ArmyUnitKind,
  DefensePosture,
  Directive,
  ExpansionPriority,
  HarassTarget,
  ProductionFocus,
} from './types';

const NOTES_MAX_CHARS = 80;
const ARMY_GOAL_MAX = 300;
const ARMY_UNIT_KINDS: readonly ArmyUnitKind[] = ['marine', 'medic', 'tank-light', 'tank'];
const EXPANSION_PRIORITIES = new Set<string>(['now', 'soon', 'hold']);
const PRODUCTION_FOCI = new Set<string>([
  'marine_mass',
  'tank_push',
  'balanced',
  'tech_up',
  'worker_first',
]);
const DEFENSE_POSTURES = new Set<string>(['aggressive', 'neutral', 'turtle']);

function isExpansionPriority(s: string): s is ExpansionPriority {
  return EXPANSION_PRIORITIES.has(s);
}
function isProductionFocus(s: string): s is ProductionFocus {
  return PRODUCTION_FOCI.has(s);
}
function isDefensePosture(s: string): s is DefensePosture {
  return DEFENSE_POSTURES.has(s);
}

export interface DirectiveParse {
  readonly directive: Directive | null;
  readonly reason?: string;
  // Fields the parser dropped or overrode; fed back to the Commander next call.
  readonly warnings: readonly string[];
}

/**
 * Parse Commander's reply into a Directive. Never throws. Coordinates may be
 * given in cells (`cell: [x, y]`, the documented form) or the older pixel
 * shapes; both become pixels internally. When `view` is supplied, ids and
 * cells are checked against the live game and rules the prompt used to plead
 * for (no tank_push without gas) are enforced here instead.
 */
export function parseDirective(
  raw: string,
  currentTick: number,
  view?: GameView,
): DirectiveParse {
  const warnings: string[] = [];
  const json = extractJson(raw);
  if (!json.ok) return { directive: null, reason: 'invalid JSON', warnings };
  let candidate = json.value;
  if (Array.isArray(candidate)) {
    if (candidate.length === 0) {
      return { directive: null, reason: 'empty array (need a directive object)', warnings };
    }
    candidate = candidate[0];
  }
  if (!isRecord(candidate)) {
    return { directive: null, reason: 'directive root must be an object', warnings };
  }

  const cellPx = view?.mapInfo.cellPx ?? 16;
  const armyTarget = parseArmyTarget(candidate.armyTarget, cellPx, view);
  if (typeof armyTarget === 'string') return { directive: null, reason: armyTarget, warnings };

  const expansionPriority = candidate.expansionPriority;
  if (typeof expansionPriority !== 'string' || !isExpansionPriority(expansionPriority)) {
    return {
      directive: null,
      reason: `expansionPriority must be one of now/soon/hold (got ${describe(expansionPriority)})`,
      warnings,
    };
  }
  const rawFocus = candidate.productionFocus;
  if (typeof rawFocus !== 'string' || !isProductionFocus(rawFocus)) {
    return {
      directive: null,
      reason: `productionFocus must be one of marine_mass/tank_push/balanced/tech_up/worker_first (got ${describe(rawFocus)})`,
      warnings,
    };
  }
  let productionFocus: ProductionFocus = rawFocus;
  const defensePosture = candidate.defensePosture;
  if (typeof defensePosture !== 'string' || !isDefensePosture(defensePosture)) {
    return {
      directive: null,
      reason: `defensePosture must be one of aggressive/neutral/turtle (got ${describe(defensePosture)})`,
      warnings,
    };
  }
  if (candidate.notes !== undefined && typeof candidate.notes !== 'string') {
    return {
      directive: null,
      reason: `notes must be a string when present (got ${describe(candidate.notes)})`,
      warnings,
    };
  }
  const notes =
    typeof candidate.notes === 'string' ? candidate.notes.slice(0, NOTES_MAX_CHARS) : undefined;

  if (productionFocus === 'tank_push' && view !== undefined && gasStarved(view)) {
    productionFocus = 'balanced';
    warnings.push('tank_push changed to balanced: no refinery is running, so factories cannot build tanks');
  }

  const buildHub = parseBuildHub(candidate.buildHub);
  if (candidate.buildHub !== undefined && buildHub === undefined) {
    warnings.push('buildHub dropped: must be [cellX, cellY] with integers 0..255');
  }
  const stagingPos = parseStaging(candidate, cellPx, view);
  if (hasStaging(candidate) && stagingPos === undefined) {
    warnings.push('staging dropped: must be "stagingCell": [cellX, cellY] inside the map');
  }
  const harassTarget = parseHarass(candidate, cellPx, view, warnings);
  const armyGoal = parseArmyGoal(candidate.armyGoal, warnings);

  const directive: Directive = {
    armyTarget,
    expansionPriority,
    productionFocus,
    defensePosture,
    setAtTick: currentTick,
    ...(notes !== undefined ? { notes } : {}),
    ...(buildHub !== undefined ? { buildHub } : {}),
    ...(stagingPos !== undefined ? { stagingPos } : {}),
    ...(harassTarget !== undefined ? { harassTarget } : {}),
    ...(armyGoal !== undefined ? { armyGoal } : {}),
  };
  return { directive, warnings };
}

function parseArmyGoal(raw: unknown, warnings: string[]): ArmyGoal | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    warnings.push('armyGoal dropped: must be an object like {"tank": 8, "marine": 20}');
    return undefined;
  }
  const out: Partial<Record<ArmyUnitKind, number>> = {};
  for (const [key, value] of Object.entries(raw)) {
    const kind = ARMY_UNIT_KINDS.find((k) => k === key);
    if (kind === undefined || typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      warnings.push(`armyGoal.${key} dropped: use marine/medic/tank-light/tank with a positive integer`);
      continue;
    }
    out[kind] = Math.min(value, ARMY_GOAL_MAX);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function gasStarved(view: GameView): boolean {
  let refineries = 0;
  let factories = 0;
  for (const e of view.myEntities) {
    if (e.underConstruction) continue;
    if (e.kind === 'refinery') refineries++;
    else if (e.kind === 'factory') factories++;
  }
  return factories > 0 && factoriesSustained(refineries) === 0;
}

function inMap(c: Cell, view: GameView | undefined): boolean {
  const w = view?.mapInfo.w ?? 256;
  const h = view?.mapInfo.h ?? 256;
  return c.cellX >= 0 && c.cellY >= 0 && c.cellX < w && c.cellY < h;
}

function parsePixelPair(raw: unknown): { x: number; y: number } | undefined {
  if (!isRecord(raw)) return undefined;
  const x = raw.x;
  const y = raw.y;
  if (typeof x !== 'number' || !Number.isFinite(x)) return undefined;
  if (typeof y !== 'number' || !Number.isFinite(y)) return undefined;
  return { x, y };
}

function hasStaging(c: Record<string, unknown>): boolean {
  return c.stagingCell !== undefined || c.stagingPos !== undefined;
}

function parseStaging(
  c: Record<string, unknown>,
  cellPx: number,
  view: GameView | undefined,
): { x: number; y: number } | undefined {
  if (c.stagingCell !== undefined) {
    const cell = asCellPair(c.stagingCell);
    return cell !== null && inMap(cell, view) ? cellCenterPx(cell, cellPx) : undefined;
  }
  return parsePixelPair(c.stagingPos);
}

function isEntityId(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function parseHarass(
  c: Record<string, unknown>,
  cellPx: number,
  view: GameView | undefined,
  warnings: string[],
): HarassTarget | undefined {
  const raw = c.harass ?? c.harassTarget;
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    warnings.push('harass dropped: must be {"targetId": N} or {"cell": [x, y]}');
    return undefined;
  }
  const hasId = raw.targetId !== undefined;
  const hasPos = raw.cell !== undefined || raw.pos !== undefined;
  if (hasId === hasPos) {
    warnings.push('harass dropped: give exactly one of "targetId" or "cell"');
    return undefined;
  }
  // The older `harassTarget` shape carried an explicit type tag; keep requiring it there.
  if (c.harass === undefined && raw.type !== (hasId ? 'id' : 'pos')) {
    warnings.push('harass dropped: use "harass": {"targetId": N} or {"cell": [x, y]}');
    return undefined;
  }
  if (hasId) {
    if (!isEntityId(raw.targetId)) {
      warnings.push('harass dropped: targetId must be a non-negative integer');
      return undefined;
    }
    if (view !== undefined && !view.visibleEnemies.some((e) => e.id === raw.targetId)) {
      warnings.push(`harass dropped: #${raw.targetId} is not a living enemy`);
      return undefined;
    }
    return { type: 'id', targetId: raw.targetId };
  }
  if (raw.cell !== undefined) {
    const cell = asCellPair(raw.cell);
    if (cell === null || !inMap(cell, view)) {
      warnings.push('harass dropped: cell must be [cellX, cellY] inside the map');
      return undefined;
    }
    return { type: 'pos', pos: cellCenterPx(cell, cellPx) };
  }
  const pos = parsePixelPair(raw.pos);
  if (pos === undefined) {
    warnings.push('harass dropped: malformed position');
    return undefined;
  }
  return { type: 'pos', pos };
}

function parseBuildHub(raw: unknown): { cellX: number; cellY: number } | undefined {
  const cell = asCellPair(raw);
  if (cell === null) return undefined;
  if (cell.cellX < 0 || cell.cellX > 255 || cell.cellY < 0 || cell.cellY > 255) return undefined;
  return cell;
}

function parseArmyTarget(
  raw: unknown,
  cellPx: number,
  view: GameView | undefined,
): ArmyTarget | string {
  if (!isRecord(raw)) return `armyTarget must be an object (got ${describe(raw)})`;
  const type = raw.type;
  if (typeof type !== 'string') {
    return `armyTarget.type must be a string (got ${describe(type)})`;
  }
  switch (type) {
    case 'idle':
      return { type: 'idle' };
    case 'defend':
      return { type: 'defend' };
    case 'attack': {
      const targetId = raw.targetId;
      if (!isEntityId(targetId)) {
        return `armyTarget.targetId must be a non-negative integer (got ${describe(targetId)})`;
      }
      if (view !== undefined && !view.visibleEnemies.some((e) => e.id === targetId)) {
        return `armyTarget.targetId ${targetId} is not a living enemy; use an id listed under Enemy bases`;
      }
      return { type: 'attack', targetId };
    }
    case 'attackMove': {
      if (raw.cell !== undefined) {
        const cell = asCellPair(raw.cell);
        if (cell === null || !inMap(cell, view)) {
          return 'armyTarget.cell must be [cellX, cellY] inside the map';
        }
        return { type: 'attackMove', pos: cellCenterPx(cell, cellPx) };
      }
      const pos = raw.pos;
      if (!isRecord(pos)) {
        return `armyTarget.pos must be an object {x,y} (got ${describe(pos)})`;
      }
      if (typeof pos.x !== 'number' || !Number.isFinite(pos.x)) {
        return `armyTarget.pos.x must be a finite number (got ${describe(pos.x)})`;
      }
      if (typeof pos.y !== 'number' || !Number.isFinite(pos.y)) {
        return `armyTarget.pos.y must be a finite number (got ${describe(pos.y)})`;
      }
      return { type: 'attackMove', pos: { x: pos.x, y: pos.y } };
    }
    default:
      return `armyTarget.type must be one of idle/defend/attack/attackMove (got "${type}")`;
  }
}

function describe(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}
