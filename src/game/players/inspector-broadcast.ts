import { CommanderAgent } from './agents/commander';
import type { Agent, Directive } from './agents/types';
import type { MultiAgentPlayer } from './multi-agent-player';
import type { GameView, LLMExchange, ViewEntity } from './types';

import {
  AGENT_NAMES,
  CHANNEL_NAME,
  TICK_SNAPSHOT_INTERVAL_TICKS,
  type AgentName,
  type InspectorMessage,
  type InspectorMessageSnapshot,
  type InspectorPerAgentSnapshot,
  type ResourceCounts,
  type ResourceSnapshot,
} from '../../ai-inspector/types';

export interface AttachInspectorOpts {
  /** Per-agent ring buffer size. Default 50. */
  readonly ringSize?: number;
  /** Override the BroadcastChannel constructor (tests). */
  readonly channelFactory?: (name: string) => BroadcastChannelLike;
}

/**
 * Minimal subset of BroadcastChannel that the broadcaster uses. Lets tests
 * inject a fake without needing to polyfill the full DOM type.
 */
export interface BroadcastChannelLike {
  postMessage(msg: InspectorMessage): void;
  addEventListener(
    type: 'message',
    listener: (e: { data: InspectorMessage }) => void,
  ): void;
  removeEventListener(
    type: 'message',
    listener: (e: { data: InspectorMessage }) => void,
  ): void;
  close(): void;
}

export interface InspectorAttachment {
  detach(): void;
}

interface AgentTrack {
  readonly name: AgentName;
  readonly agent: Agent;
  ring: LLMExchange[];
  // Per-tick broadcast ledger keyed by tickAtRequest so we catch:
  //   1. brand-new exchanges (key absent)
  //   2. in-place status flips (pending → ok|error) on the SAME exchange,
  //      including the case where a newer exchange has already replaced it
  //      at the head and head-only diffing would silently miss the flip.
  // Pruned each pass against the agent's current recentExchanges() to bound
  // memory growth — the agent's own buffer is capped at historyCap=10.
  broadcastStatus: Map<number, LLMExchange['status']>;
  lastInFlight: boolean;
}

/**
 * Phase 64-E inspector-side broadcaster. Subscribes to MultiAgentPlayer's
 * post-tick hook; on each tick diffs each agent's `recentExchanges()` head
 * (newest at index 0) and `isInFlight()`, posting messages to the
 * BroadcastChannel when changed. Also replies to snapshot-request messages
 * with the full per-agent ring contents.
 *
 * Diff strategy notes (against the in-place mutation pattern in
 * commander/production/combat):
 *   - `pushExchange` prepends `{...e}` so the head reference changes when a
 *     new exchange begins. We track `(tickAtRequest, status)`: a different
 *     tickAtRequest = new request, a same tickAtRequest with changed status
 *     = the same exchange transitioning pending → ok|error post-await. Both
 *     emit a fresh `{kind:'exchange'}` message so the inspector replaces by
 *     tickAtRequest.
 *   - The ring buffer holds *snapshots* (shallow clones) of the published
 *     exchange so a snapshot-request reply isn't subject to later mutation
 *     of the same record. Cap defaults to 50 per the spec.
 */
export function attachInspector(
  player: MultiAgentPlayer,
  opts: AttachInspectorOpts = {},
): InspectorAttachment {
  const ringSize = Math.max(1, opts.ringSize ?? 50);
  const factory = opts.channelFactory ?? defaultChannelFactory();
  const channel = factory(CHANNEL_NAME);

  const tracks: AgentTrack[] = [];
  const commander: Agent | null = player.commander;
  const production: Agent | null = player.production;
  const combat: Agent | null = player.combat;
  if (commander !== null) tracks.push(makeTrack('commander', commander));
  if (production !== null) tracks.push(makeTrack('production', production));
  if (combat !== null) tracks.push(makeTrack('combat', combat));

  let lastDirectiveTick: number | null = null;
  let lastTick = 0;
  // Phase 68-E: cache the most recent ResourceSnapshot so a snapshot-request
  // reply (which can fire mid-window before the periodic tickSnapshot loop
  // produces its next entry) carries up-to-date resource data. Null until the
  // first tick lands; snapshot-request reply omits the resources field then.
  let lastResources: ResourceSnapshot | null = null;
  // Track the last tick at which we broadcast a tickSnapshot so we can fire
  // exactly once per TICK_SNAPSHOT_INTERVAL_TICKS rather than on every tick.
  let lastTickSnapshotEmitted: number | null = null;

  const onMessage = (e: { data: InspectorMessage }): void => {
    if (e.data.kind === 'snapshot-request') {
      channel.postMessage(buildSnapshot(lastTick, commander, tracks, lastResources));
    }
  };
  channel.addEventListener('message', onMessage);

  const observe = (): void => {
    for (const t of tracks) {
      const recent = t.agent.recentExchanges();
      // Walk oldest → newest so the broadcast order matches request order
      // even when multiple exchanges flipped between hook calls.
      const seen = new Set<number>();
      for (let i = recent.length - 1; i >= 0; i--) {
        const ex = recent[i];
        seen.add(ex.tickAtRequest);
        const last = t.broadcastStatus.get(ex.tickAtRequest);
        if (last === ex.status) continue;
        t.broadcastStatus.set(ex.tickAtRequest, ex.status);
        const snap = snapshotExchange(ex);
        pushRing(t.ring, snap, ringSize);
        channel.postMessage({
          kind: 'exchange',
          agent: t.name,
          exchange: snap,
        });
      }
      // Prune ledger entries for exchanges the agent has aged out of its own
      // history — keeps the map bounded to roughly historyCap=10.
      for (const key of t.broadcastStatus.keys()) {
        if (!seen.has(key)) t.broadcastStatus.delete(key);
      }
      const flight = t.agent.isInFlight();
      if (flight !== t.lastInFlight) {
        t.lastInFlight = flight;
        channel.postMessage({
          kind: 'inflight',
          agent: t.name,
          inFlight: flight,
        });
      }
    }
    if (commander instanceof CommanderAgent) {
      const dir: Directive | null = commander.latestDirective();
      if (dir !== null && dir.setAtTick !== lastDirectiveTick) {
        lastDirectiveTick = dir.setAtTick;
        channel.postMessage({
          kind: 'directive',
          directive: dir,
          setAtTick: dir.setAtTick,
        });
      }
    }
  };

  const onAfterTick = (view: GameView): void => {
    lastTick = view.tick;
    // Phase 68-E: derive the resource snapshot from the view we just received.
    // Cheap (single pass over myEntities); no per-tick math beyond what
    // state-summary already does for the LLM prompt.
    lastResources = buildResourceSnapshot(view);
    // Periodic broadcast every N ticks. We compare against the last tick we
    // emitted (rather than `view.tick % N === 0`) so player.viewIntervalTicks
    // skips don't cause us to silently miss the boundary.
    const sinceLast =
      lastTickSnapshotEmitted === null
        ? Number.POSITIVE_INFINITY
        : view.tick - lastTickSnapshotEmitted;
    if (sinceLast >= TICK_SNAPSHOT_INTERVAL_TICKS) {
      channel.postMessage({ kind: 'tickSnapshot', snapshot: lastResources });
      lastTickSnapshotEmitted = view.tick;
    }
    observe();
  };
  player.setOnAfterTick(onAfterTick);

  return {
    detach: () => {
      player.setOnAfterTick(null);
      channel.removeEventListener('message', onMessage);
      channel.close();
    },
  };
}

function makeTrack(name: AgentName, agent: Agent): AgentTrack {
  return {
    name,
    agent,
    ring: [],
    broadcastStatus: new Map(),
    lastInFlight: false,
  };
}

function snapshotExchange(e: LLMExchange): LLMExchange {
  return {
    tickAtRequest: e.tickAtRequest,
    requestedAtMs: e.requestedAtMs,
    respondedAtMs: e.respondedAtMs,
    prompt: e.prompt,
    rawResponse: e.rawResponse,
    parsedCount: e.parsedCount,
    status: e.status,
    ...(e.error !== undefined ? { error: e.error } : {}),
  };
}

function pushRing(
  ring: LLMExchange[],
  next: LLMExchange,
  cap: number,
): void {
  // Replace by tickAtRequest: pending → ok updates the same slot rather than
  // doubling rows in the inspector.
  for (let i = 0; i < ring.length; i++) {
    if (ring[i].tickAtRequest === next.tickAtRequest) {
      ring[i] = next;
      return;
    }
  }
  ring.unshift(next);
  if (ring.length > cap) ring.length = cap;
}

function buildSnapshot(
  tick: number,
  commander: Agent | null,
  tracks: readonly AgentTrack[],
  resources: ResourceSnapshot | null,
): InspectorMessageSnapshot {
  const directive: Directive | null =
    commander instanceof CommanderAgent ? commander.latestDirective() : null;
  const perAgent: InspectorPerAgentSnapshot[] = [];
  for (const name of AGENT_NAMES) {
    const t = tracks.find((x) => x.name === name);
    if (t === undefined) continue;
    perAgent.push({
      agent: t.name,
      recentExchanges: t.ring.slice(),
      inFlight: t.lastInFlight,
    });
  }
  return {
    kind: 'snapshot',
    tick,
    directive,
    perAgent,
    ...(resources !== null ? { resources } : {}),
  };
}

/**
 * Phase 68-E: derive a ResourceSnapshot from the AI player's GameView. Sourced
 * from view.myEntities (single team-scoped pass) + view.resources + view.income.
 *
 * tank-light is bucketed separately from tank — engine treats them as distinct
 * UnitKinds with different roles, and the user wants to see composition
 * explicitly in the inspector even though state-summary lumps them together.
 *
 * income is optional on GameView (legacy fixtures may construct without an
 * IncomeTracker) — we fall back to 0 for both per-min values when undefined.
 */
function buildResourceSnapshot(view: GameView): ResourceSnapshot {
  const counts = countViewEntities(view.myEntities);
  return {
    tick: view.tick,
    minerals: view.resources.minerals,
    gas: view.resources.gas,
    mineralsPerMin: view.income?.minerals ?? 0,
    gasPerMin: view.income?.gas ?? 0,
    counts,
  };
}

function countViewEntities(entities: readonly ViewEntity[]): ResourceCounts {
  let workers = 0;
  let marines = 0;
  let tanks = 0;
  let tankLights = 0;
  let medics = 0;
  let commandCenters = 0;
  let supplyDepots = 0;
  let barracks = 0;
  let factories = 0;
  let turrets = 0;
  let refineries = 0;
  for (const e of entities) {
    switch (e.kind) {
      case 'worker':
        workers++;
        break;
      case 'marine':
        marines++;
        break;
      case 'tank':
        tanks++;
        break;
      case 'tank-light':
        tankLights++;
        break;
      case 'medic':
        medics++;
        break;
      case 'commandCenter':
        commandCenters++;
        break;
      case 'supplyDepot':
        supplyDepots++;
        break;
      case 'barracks':
        barracks++;
        break;
      case 'factory':
        factories++;
        break;
      case 'turret':
        turrets++;
        break;
      case 'refinery':
        refineries++;
        break;
      // Other kinds (mineralNode/gasGeyser/enemyDummy) shouldn't appear in
      // myEntities (buildView partitions by team), but if they do we ignore
      // them rather than throwing.
      default:
        break;
    }
  }
  const armyTotal = marines + tanks + tankLights + medics;
  const buildingsTotal =
    commandCenters + supplyDepots + barracks + factories + turrets + refineries;
  return {
    workers,
    army: { marines, tanks, tankLights, medics, total: armyTotal },
    buildings: {
      commandCenters,
      supplyDepots,
      barracks,
      factories,
      turrets,
      refineries,
      total: buildingsTotal,
    },
  };
}

function defaultChannelFactory(): (name: string) => BroadcastChannelLike {
  return (name: string) => {
    if (typeof globalThis.BroadcastChannel !== 'function') {
      throw new Error(
        'attachInspector: globalThis.BroadcastChannel unavailable; pass opts.channelFactory',
      );
    }
    return new globalThis.BroadcastChannel(name);
  };
}
