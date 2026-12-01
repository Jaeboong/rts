export type EntityId = number;
export type Team = 'player' | 'enemy' | 'neutral';

export interface Vec2 {
  x: number;
  y: number;
}

export type UnitKind = 'worker' | 'marine' | 'tank' | 'tank-light' | 'medic' | 'enemyDummy';
export type BuildingKind =
  | 'commandCenter'
  | 'barracks'
  | 'turret'
  | 'refinery'
  | 'factory'
  | 'supplyDepot';
export type EntityKind = UnitKind | BuildingKind | 'mineralNode' | 'gasGeyser';

export type Command =
  | { type: 'move'; target: Vec2 }
  | { type: 'attackMove'; target: Vec2 }
  | { type: 'attack'; targetId: EntityId }
  | { type: 'gather'; nodeId: EntityId }
  | { type: 'build'; buildingId: EntityId };

export interface ProductionItem {
  produces: UnitKind;
  totalSeconds: number;
  remainingSeconds: number;
}

export type GatherSubState =
  | 'toNode'
  | 'mining'
  | 'toDepot'
  | 'depositing'
  | 'waitForDepot';
export type HealSubState = 'idle' | 'following' | 'healing';

export interface Entity {
  id: EntityId;
  kind: EntityKind;
  team: Team;
  pos: Vec2;
  hp: number;
  hpMax: number;

  // Units
  speed?: number;
  // Phase 58 convoy: when set, movementSystem uses this instead of `speed`.
  // Stamped by issueRightClick / issueAttackModeClick on group move/attackMove
  // (≥2 formation members) to the slowest unit's speed; cleared otherwise.
  groupSpeed?: number;
  radius?: number;
  command?: Command | null;
  path?: Vec2[] | null;
  pathTargetCell?: { x: number; y: number } | null;
  carrying?: number;
  gatherSubState?: GatherSubState;
  gatherTimer?: number;
  gatherHomeId?: EntityId | null;
  gatherNodeId?: EntityId | null;

  // Combatants (units + turret)
  attackTargetId?: EntityId | null;
  attackCooldown?: number;
  attackRange?: number;
  attackDamage?: number;
  attackInterval?: number;
  sightRange?: number;

  // Medic-only: heal AI tuning + runtime state.
  healRate?: number;
  healRange?: number;
  healSubState?: HealSubState;
  healTargetId?: EntityId | null;
  healTimer?: number;
  // Recent-fire visual signal (ms remaining); drives attack-pose sprite swap and any flash effect.
  attackEffectMs?: number;

  // Phase 56-A: in attackRange of a live target → don't move, fire instead.
  // Replaces the old `path = null` halt mechanism; preserving the path lets
  // the unit resume walking smoothly when target moves out of range, instead
  // of waiting on shouldRepath (0.5s) to rebuild a path.
  combatHold?: boolean;

  // Phase 60-A: velocity selected by the ORCA solver in PASS B of
  // movementSystem; written in PASS C and read by neighbours next tick as
  // their `other.vel` input. Undefined on freshly spawned units (treated
  // as zero) and on entities that don't move (buildings, resources).
  vel?: Vec2;

  // Facing angle in radians, atan2(dy, dx) convention (east=0, south=+π/2, north=−π/2).
  // Set on units that visually rotate (worker, marine, tank). Buildings, enemyDummy, resources omit.
  facing?: number;

  // Buildings
  cellX?: number;
  cellY?: number;
  sizeW?: number;
  sizeH?: number;
  underConstruction?: boolean;
  buildTotalSeconds?: number;
  buildProgress?: number;
  productionQueue?: ProductionItem[];
  rallyPoint?: Vec2 | null;

  // Resource node
  remaining?: number;

  // Gas geyser claim (refineryId on the geyser when claimed)
  refineryId?: EntityId | null;
  // Mineral node claim (depotId on the node when claimed by a supplyDepot)
  depotId?: EntityId | null;
  // Refinery → underlying gas geyser (mirror); Supply depot → underlying mineral node.
  geyserId?: EntityId | null;
  mineralNodeId?: EntityId | null;
  // Refinery production accumulator (seconds of gas produced fractionally)
  gasAccumulator?: number;

  // Idle-auto-gather: tick at which a worker first became idle (no command, no path,
  // no gather sub-state). Cleared the moment any of those conditions flip. Used by
  // idleAutoGatherSystem to trigger auto-gather after IDLE_THRESHOLD_TICKS elapsed.
  idleSinceTick?: number;

  // Last entity that dealt damage to this entity. Set in combatSystem before the
  // hp deduction so a kill-shot also records the attacker. Never cleared — it's
  // only read on death for event-tracker attribution, so staleness is harmless.
  lastDamageBy?: EntityId;

  // Phase 65 — worker auto-flee state. Set by alertResponseSystem on worker
  // damage; cleared on path arrival (see movement.ts PASS C).
  flee?: boolean;

  // Phase 68-B — auto-retreat threshold for harass/skirmish detachments. When
  // hp/hpMax drops below this fraction the auto-retreat system issues a move
  // command toward `retreatPos`. Both fields are set together at dispatch
  // time (combat agent / scripted harass paths); auto-retreat is a no-op when
  // either is missing. Range 0..1; 0 disables (never retreat — equivalent to
  // omitting), 1 means "retreat at any HP".
  autoRetreatHpPct?: number;
  // PIXEL coords for the retreat destination. Typically a friendly CC center
  // or a safe staging cell.
  retreatPos?: Vec2;
  // Internal tag set by auto-retreat system once it has issued the retreat
  // move; prevents re-issuing the same path every tick. Cleared if hp
  // recovers above threshold so the unit can be re-detached later.
  autoRetreatTriggered?: boolean;

  // Phase 49 scripted tactical/micro state (engine-level, not LLM). Single optional
  // struct so the Entity diff stays minimal:
  //   phase 'retreating'  → low-HP unit walking back to nearest own CC
  //   phase 'returning'   → finished a chase, walking back to engagementOrigin
  //   engagementOrigin    → snapshot of pos at the start of the current engagement;
  //                         used by chase logic to bound how far the unit roams from
  //                         the line and to know where to walk back to.
  // Cleared by tacticalSystem when the trigger condition flips (HP recovers, chase
  // returned home, target lost). See systems/tactical.ts for invariants.
  tacticalState?: {
    phase?: 'retreating' | 'returning';
    engagementOrigin?: Vec2;
  };

  dead?: boolean;
}

export const CELL = 16;
// Phase 46 — map v2 expansion: 4× area (128² → 256²) for explicit expansion gameplay.
// All grid-derived constants below auto-track. Other modules (pathfinding, occupancy,
// renderer culling) consume GRID_W/GRID_H, so this is the single mutation point.
export const GRID_W = 256;
export const GRID_H = 256;
export const WORLD_W = GRID_W * CELL;
export const WORLD_H = GRID_H * CELL;
