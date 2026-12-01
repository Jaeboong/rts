import type { EntityId, Vec2 } from '../../../types';
import type { LossSummary } from '../prompts/loss-window';
import type { AICommand, CommandResult, GameView, LLMExchange } from '../types';

export interface ArmyTargetAttack {
  readonly type: 'attack';
  readonly targetId: EntityId;
}
export interface ArmyTargetAttackMove {
  readonly type: 'attackMove';
  readonly pos: Vec2;
}
export interface ArmyTargetDefend {
  readonly type: 'defend';
}
export interface ArmyTargetIdle {
  readonly type: 'idle';
}
export type ArmyTarget =
  | ArmyTargetAttack
  | ArmyTargetAttackMove
  | ArmyTargetDefend
  | ArmyTargetIdle;

export type ExpansionPriority = 'now' | 'soon' | 'hold';
export type ProductionFocus =
  | 'marine_mass'
  | 'tank_push'
  | 'balanced'
  | 'tech_up'
  | 'worker_first';
export type DefensePosture = 'aggressive' | 'neutral' | 'turtle';

/**
 * Phase 68-B — optional harass directive. Commander designates a small
 * detached force target; Combat picks a 6-8 unit subset and dispatches them
 * to attackMove there with autoRetreatHpPct so they pull back when
 * threatened. Two shapes:
 *   - { type: 'pos', pos: {x,y} } in PIXEL coords — harass an open area or
 *     enemy worker line that has no clean targetId.
 *   - { type: 'id', targetId: N } — focus on a specific lightly-defended
 *     building (use the Enemy buildings list).
 */
export type HarassTarget =
  | { readonly type: 'pos'; readonly pos: { readonly x: number; readonly y: number } }
  | { readonly type: 'id'; readonly targetId: EntityId };

export type ArmyUnitKind = 'marine' | 'medic' | 'tank-light' | 'tank';

/**
 * Unit counts the army should reach before an ordered attack goes in.
 * Production fills the shortfall first; the combat layer holds the push until
 * every listed kind is at or above its number.
 */
export type ArmyGoal = Readonly<Partial<Record<ArmyUnitKind, number>>>;

export interface Directive {
  readonly armyTarget: ArmyTarget;
  readonly expansionPriority: ExpansionPriority;
  readonly productionFocus: ProductionFocus;
  readonly defensePosture: DefensePosture;
  readonly notes?: string;
  readonly setAtTick: number;
  /**
   * Phase 67 — optional zoning hint. CELL coordinates (NOT pixels).
   * Commander designates a hub; Production clusters non-economic buildings
   * (barracks, factory, turret) within ~12 cells of this point. Optional —
   * if absent, Production picks freely.
   */
  readonly buildHub?: { readonly cellX: number; readonly cellY: number };
  /**
   * Phase 68-B — optional army staging waypoint. PIXEL coords. Combat
   * gathers ~70%+ of the army at this point before pushing to armyTarget.
   * Omit for direct push (small skirmishes / no defended approach).
   */
  readonly stagingPos?: { readonly x: number; readonly y: number };
  /**
   * Phase 68-B — optional harass directive. See HarassTarget jsdoc above.
   */
  readonly harassTarget?: HarassTarget;
  readonly armyGoal?: ArmyGoal;
}

export const DEFAULT_DIRECTIVE: Directive = {
  armyTarget: { type: 'idle' },
  expansionPriority: 'soon',
  productionFocus: 'balanced',
  defensePosture: 'neutral',
  setAtTick: -1,
};

export type AgentEffort = 'low' | 'medium' | 'high';

export interface AgentRunContext {
  readonly view: GameView;
  readonly directive: Directive;
  readonly recent?: LossSummary;
}

export interface Agent {
  readonly name: string;
  readonly effort: AgentEffort;
  tick(now: number, ctx: AgentRunContext): readonly AICommand[];
  isInFlight(): boolean;
  recentExchanges(): readonly LLMExchange[];
  /**
   * Phase 64-D: MultiAgentPlayer routes per-agent command outcomes here. Only
   * the agent that emitted a given command sees its result, so each agent's
   * decision-history records its own commands without contamination from the
   * sibling slice. Commander emits no commands and omits this method.
   */
  onCommandResults?(results: readonly CommandResult[]): void;
}
