import type {
  ArmyTarget,
  DefensePosture,
  Directive,
  ExpansionPriority,
  HarassTarget,
  ProductionFocus,
} from './types';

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

/**
 * Parse Commander's raw LLM response into a Directive. Mirrors parser.ts
 * defensiveness — strips markdown fences, accepts an LLM that wrapped a single
 * directive in an array, validates each field against its union before
 * committing. Never throws.
 */
export function parseDirective(
  raw: string,
  currentTick: number,
): { directive: Directive | null; reason?: string } {
  const body = stripFence(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { directive: null, reason: 'invalid JSON' };
  }

  let candidate: unknown = parsed;
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return { directive: null, reason: 'empty array (need a directive object)' };
    }
    candidate = parsed[0];
  }

  if (!isRecord(candidate)) {
    return {
      directive: null,
      reason: 'directive root must be an object',
    };
  }

  const armyTarget = parseArmyTarget(candidate.armyTarget);
  if (typeof armyTarget === 'string') {
    return { directive: null, reason: armyTarget };
  }

  const expansionPriority = candidate.expansionPriority;
  if (typeof expansionPriority !== 'string' || !isExpansionPriority(expansionPriority)) {
    return {
      directive: null,
      reason: `expansionPriority must be one of now/soon/hold (got ${describe(expansionPriority)})`,
    };
  }

  const productionFocus = candidate.productionFocus;
  if (typeof productionFocus !== 'string' || !isProductionFocus(productionFocus)) {
    return {
      directive: null,
      reason: `productionFocus must be one of marine_mass/tank_push/balanced/tech_up/worker_first (got ${describe(productionFocus)})`,
    };
  }

  const defensePosture = candidate.defensePosture;
  if (typeof defensePosture !== 'string' || !isDefensePosture(defensePosture)) {
    return {
      directive: null,
      reason: `defensePosture must be one of aggressive/neutral/turtle (got ${describe(defensePosture)})`,
    };
  }

  let notes: string | undefined;
  if (candidate.notes !== undefined) {
    if (typeof candidate.notes !== 'string') {
      return {
        directive: null,
        reason: `notes must be a string when present (got ${describe(candidate.notes)})`,
      };
    }
    notes = candidate.notes;
  }

  const buildHub = parseBuildHub(candidate.buildHub);
  const stagingPos = parseStagingPos(candidate.stagingPos);
  const harassTarget = parseHarassTarget(candidate.harassTarget);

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
  };
  return { directive };
}

/**
 * Phase 68-B — parse an optional pixel-coord staging waypoint. Mirrors
 * parseBuildHub's robustness: invalid value → undefined, parent directive
 * still parses. Pixel coords are floats; just require finite numbers (no
 * integer constraint, no [0..255] cell range).
 */
function parseStagingPos(
  raw: unknown,
): { x: number; y: number } | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) return undefined;
  const x = raw.x;
  const y = raw.y;
  if (typeof x !== 'number' || !Number.isFinite(x)) return undefined;
  if (typeof y !== 'number' || !Number.isFinite(y)) return undefined;
  return { x, y };
}

/**
 * Phase 68-B — parse an optional harass directive. Two valid shapes:
 *   { type: 'pos', pos: {x, y} }  — pixel coords
 *   { type: 'id',  targetId: N }  — non-negative integer entity id
 * Reject (drop silently) when both pos AND targetId are present (ambiguous),
 * when type is missing/unknown, or when the corresponding payload is
 * malformed. Parent directive still parses on rejection.
 */
function parseHarassTarget(raw: unknown): HarassTarget | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) return undefined;
  const type = raw.type;
  if (typeof type !== 'string') return undefined;

  // Reject the ambiguous "both shapes present" case explicitly. An LLM that
  // emits both `pos` and `targetId` doesn't know which it wants — silently
  // picking one would mask the bug; better to drop the whole field.
  const hasPos = raw.pos !== undefined;
  const hasTargetId = raw.targetId !== undefined;
  if (hasPos && hasTargetId) return undefined;

  if (type === 'pos') {
    const pos = raw.pos;
    if (!isRecord(pos)) return undefined;
    const x = pos.x;
    const y = pos.y;
    if (typeof x !== 'number' || !Number.isFinite(x)) return undefined;
    if (typeof y !== 'number' || !Number.isFinite(y)) return undefined;
    return { type: 'pos', pos: { x, y } };
  }
  if (type === 'id') {
    const targetId = raw.targetId;
    if (
      typeof targetId !== 'number' ||
      !Number.isFinite(targetId) ||
      !Number.isInteger(targetId) ||
      targetId < 0
    ) {
      return undefined;
    }
    return { type: 'id', targetId };
  }
  return undefined;
}

/**
 * Phase 67 — parse the optional buildHub field. Returns the hub when valid,
 * undefined otherwise. Never rejects the parent directive; an invalid hub is
 * silently dropped (Commander may simply have hallucinated bad coords). Cells
 * must be integers within [0, 255].
 */
function parseBuildHub(
  raw: unknown,
): { cellX: number; cellY: number } | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) return undefined;
  const cellX = raw.cellX;
  const cellY = raw.cellY;
  if (!isCellCoord(cellX)) return undefined;
  if (!isCellCoord(cellY)) return undefined;
  return { cellX, cellY };
}

function isCellCoord(v: unknown): v is number {
  return (
    typeof v === 'number' &&
    Number.isFinite(v) &&
    Number.isInteger(v) &&
    v >= 0 &&
    v <= 255
  );
}

function parseArmyTarget(raw: unknown): ArmyTarget | string {
  if (!isRecord(raw)) {
    return `armyTarget must be an object (got ${describe(raw)})`;
  }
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
      if (
        typeof targetId !== 'number' ||
        !Number.isFinite(targetId) ||
        !Number.isInteger(targetId) ||
        targetId < 0
      ) {
        return `armyTarget.targetId must be a non-negative integer (got ${describe(targetId)})`;
      }
      return { type: 'attack', targetId };
    }
    case 'attackMove': {
      const pos = raw.pos;
      if (!isRecord(pos)) {
        return `armyTarget.pos must be an object {x,y} (got ${describe(pos)})`;
      }
      const x = pos.x;
      const y = pos.y;
      if (typeof x !== 'number' || !Number.isFinite(x)) {
        return `armyTarget.pos.x must be a finite number (got ${describe(x)})`;
      }
      if (typeof y !== 'number' || !Number.isFinite(y)) {
        return `armyTarget.pos.y must be a finite number (got ${describe(y)})`;
      }
      return { type: 'attackMove', pos: { x, y } };
    }
    default:
      return `armyTarget.type must be one of idle/defend/attack/attackMove (got "${type}")`;
  }
}

function stripFence(raw: string): string {
  const fence = /```(?:json)?\s*([\s\S]*?)\s*```/m.exec(raw);
  if (fence) return fence[1].trim();
  return raw.trim();
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function describe(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}
