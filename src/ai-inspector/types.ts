import type { Directive } from '../game/players/agents/types';
import type { AICommand, CommandResult, LLMExchange } from '../game/players/types';

export type AgentName = 'commander' | 'production' | 'combat';

export interface InspectorMessageExchange {
  readonly kind: 'exchange';
  readonly agent: AgentName;
  readonly exchange: LLMExchange;
  readonly commands?: readonly AICommand[];
  readonly commandResults?: readonly CommandResult[];
}

export interface InspectorMessageDirective {
  readonly kind: 'directive';
  readonly directive: Directive;
  readonly setAtTick: number;
}

export interface InspectorMessageInflight {
  readonly kind: 'inflight';
  readonly agent: AgentName;
  readonly inFlight: boolean;
}

export interface InspectorPerAgentSnapshot {
  readonly agent: AgentName;
  readonly recentExchanges: readonly LLMExchange[];
  readonly inFlight: boolean;
}

/**
 * Phase 68-E: live AI player resource panel data. Posted periodically by the
 * broadcaster (every TICK_SNAPSHOT_INTERVAL_TICKS) and also embedded in
 * snapshot-request replies so a freshly-opened inspector tab populates the
 * panel without waiting for the next tick window.
 *
 * Counts derive from the AI player's `view.myEntities` — the same data the
 * agents see when making decisions, so the panel reflects "what the LLM thinks
 * it has", not raw world state. tank-light is intentionally bucketed
 * separately from tank (state-summary lumps them together in `tanks`, but the
 * inspector panel surfaces them apart for visibility into composition).
 */
export interface ResourceCounts {
  readonly workers: number;
  readonly army: {
    readonly marines: number;
    readonly tanks: number;
    readonly tankLights: number;
    readonly medics: number;
    readonly total: number;
  };
  readonly buildings: {
    readonly commandCenters: number;
    readonly supplyDepots: number;
    readonly barracks: number;
    readonly factories: number;
    readonly turrets: number;
    readonly refineries: number;
    readonly total: number;
  };
}

export interface ResourceSnapshot {
  readonly tick: number;
  readonly minerals: number;
  readonly gas: number;
  readonly mineralsPerMin: number;
  readonly gasPerMin: number;
  readonly counts: ResourceCounts;
}

export interface InspectorMessageTickSnapshot {
  readonly kind: 'tickSnapshot';
  readonly snapshot: ResourceSnapshot;
}

export interface InspectorMessageSnapshot {
  readonly kind: 'snapshot';
  readonly tick: number;
  readonly directive: Directive | null;
  readonly perAgent: readonly InspectorPerAgentSnapshot[];
  /**
   * Phase 68-E: when present, lets a freshly-opened inspector populate the
   * resource panel from the snapshot-request reply without waiting up to 1s
   * for the next periodic tickSnapshot. Optional so old fixtures still type.
   */
  readonly resources?: ResourceSnapshot;
}

export interface InspectorMessageSnapshotRequest {
  readonly kind: 'snapshot-request';
}

export type InspectorMessage =
  | InspectorMessageExchange
  | InspectorMessageDirective
  | InspectorMessageInflight
  | InspectorMessageSnapshot
  | InspectorMessageSnapshotRequest
  | InspectorMessageTickSnapshot;

export const CHANNEL_NAME = 'rts2-ai-inspector';

export const AGENT_NAMES: readonly AgentName[] = ['commander', 'production', 'combat'];

/**
 * Phase 68-E: cadence for the live resource panel. 20 ticks @ 20Hz = 1s, which
 * is fast enough to feel "live" but slow enough to stay invisible on the BroadcastChannel
 * traffic budget (alongside per-tick exchange/inflight diffs).
 */
export const TICK_SNAPSHOT_INTERVAL_TICKS = 20;

/**
 * Phase 68-E: 1 supply depot supports 6 workers (user spec — ceiling). Used
 * to compute saturation in resource-render.ts: depots×6 = soft cap.
 */
export const WORKERS_PER_DEPOT = 6;

/**
 * Phase 68-E: gas income threshold below which the panel surfaces a low-gas
 * warning. 20/min ≈ one tank's worth of gas every 5 minutes — slow enough
 * that `tank_push` is unsustainable. Above this we leave gas unannotated.
 */
export const GAS_INCOME_LOW_THRESHOLD = 20;
