import { describe, expect, it } from 'vitest';

import type { Agent, AgentRunContext } from './agents/types';
import {
  attachInspector,
  type BroadcastChannelLike,
} from './inspector-broadcast';
import { MultiAgentPlayer } from './multi-agent-player';
import type {
  AICommand,
  CommandResult,
  GameView,
  LLMExchange,
} from './types';

import type { InspectorMessage } from '../../ai-inspector/types';

// Phase 68-E tickSnapshot suite split out of inspector-broadcast.test.ts so
// each file stays under the project's 500-line ceiling. The shared StubAgent
// + fake-channel scaffolding is duplicated rather than re-exported because
// test files importing from each other complicate vitest's module-graph
// snapshotting.

interface FakeChannel extends BroadcastChannelLike {
  posted: InspectorMessage[];
  receive(msg: InspectorMessage): void;
  closed: boolean;
}

function makeFakeChannel(): FakeChannel {
  const posted: InspectorMessage[] = [];
  const listeners: ((e: { data: InspectorMessage }) => void)[] = [];
  return {
    posted,
    closed: false,
    postMessage(msg: InspectorMessage): void {
      posted.push(msg);
    },
    addEventListener(_t, listener): void {
      listeners.push(listener);
    },
    removeEventListener(_t, listener): void {
      const i = listeners.indexOf(listener);
      if (i >= 0) listeners.splice(i, 1);
    },
    close(): void {
      this.closed = true;
    },
    receive(msg: InspectorMessage): void {
      for (const l of listeners) l({ data: msg });
    },
  };
}

class StubAgent implements Agent {
  readonly name: string;
  readonly effort = 'medium' as const;
  exchanges: LLMExchange[] = [];
  inFlightFlag = false;
  cmds: AICommand[] = [];
  constructor(name: string) {
    this.name = name;
  }
  tick(_now: number, _ctx: AgentRunContext): readonly AICommand[] {
    return this.cmds;
  }
  isInFlight(): boolean {
    return this.inFlightFlag;
  }
  recentExchanges(): readonly LLMExchange[] {
    return this.exchanges;
  }
  onCommandResults(_r: readonly CommandResult[]): void {}
}

function emptyView(tick = 0): GameView {
  return {
    tick,
    resources: { minerals: 0, gas: 0 },
    myEntities: [],
    visibleEnemies: [],
    visibleResources: [],
    mapInfo: { w: 64, h: 64, cellPx: 32 },
  };
}

function viewWithResources(tick: number, opts: {
  readonly minerals?: number;
  readonly gas?: number;
  readonly mineralsPerMin?: number;
  readonly gasPerMin?: number;
  readonly workers?: number;
  readonly marines?: number;
  readonly tanks?: number;
  readonly tankLights?: number;
  readonly medics?: number;
  readonly commandCenters?: number;
  readonly supplyDepots?: number;
  readonly barracks?: number;
  readonly factories?: number;
  readonly refineries?: number;
}): GameView {
  // Mutable accumulator; spread into the readonly view field at return time.
  const myEntities: {
    id: number;
    kind: string;
    team: 'enemy';
    pos: { x: number; y: number };
    hp: number;
    maxHp: number;
  }[] = [];
  let id = 1;
  function add(kind: string, count: number): void {
    for (let i = 0; i < count; i++) {
      myEntities.push({
        id: id++,
        kind,
        team: 'enemy',
        pos: { x: 0, y: 0 },
        hp: 1,
        maxHp: 1,
      });
    }
  }
  add('worker', opts.workers ?? 0);
  add('marine', opts.marines ?? 0);
  add('tank', opts.tanks ?? 0);
  add('tank-light', opts.tankLights ?? 0);
  add('medic', opts.medics ?? 0);
  add('commandCenter', opts.commandCenters ?? 0);
  add('supplyDepot', opts.supplyDepots ?? 0);
  add('barracks', opts.barracks ?? 0);
  add('factory', opts.factories ?? 0);
  add('refinery', opts.refineries ?? 0);
  return {
    tick,
    resources: { minerals: opts.minerals ?? 0, gas: opts.gas ?? 0 },
    myEntities,
    visibleEnemies: [],
    visibleResources: [],
    mapInfo: { w: 64, h: 64, cellPx: 32 },
    income: { minerals: opts.mineralsPerMin ?? 0, gas: opts.gasPerMin ?? 0 },
  };
}

describe('attachInspector — Phase 68-E tickSnapshot', () => {
  it('posts a tickSnapshot on the very first tick (counter starts at null = +∞ since-last)', () => {
    const production = new StubAgent('production');
    const player = new MultiAgentPlayer('enemy', { production });
    const ch = makeFakeChannel();
    attachInspector(player, { channelFactory: () => ch });

    player.tick(
      viewWithResources(1, {
        minerals: 500,
        gas: 50,
        mineralsPerMin: 240,
        gasPerMin: 12,
        workers: 12,
        supplyDepots: 3,
      }),
      1 / 20,
    );
    const ticks = ch.posted.filter((m) => m.kind === 'tickSnapshot');
    expect(ticks).toHaveLength(1);
    if (ticks[0].kind === 'tickSnapshot') {
      const s = ticks[0].snapshot;
      expect(s.tick).toBe(1);
      expect(s.minerals).toBe(500);
      expect(s.gas).toBe(50);
      expect(s.mineralsPerMin).toBe(240);
      expect(s.gasPerMin).toBe(12);
      expect(s.counts.workers).toBe(12);
      expect(s.counts.buildings.supplyDepots).toBe(3);
    }
  });

  it('emits a single tickSnapshot per TICK_SNAPSHOT_INTERVAL_TICKS window (20 ticks)', () => {
    const production = new StubAgent('production');
    const player = new MultiAgentPlayer('enemy', { production });
    const ch = makeFakeChannel();
    attachInspector(player, { channelFactory: () => ch });

    // First tick fires once. Then ticks 2..20 should NOT fire (sinceLast<20).
    // Tick 21 (sinceLast=20) is the next emission.
    for (let t = 1; t <= 21; t++) {
      player.tick(emptyView(t), 1 / 20);
    }
    const ticks = ch.posted.filter((m) => m.kind === 'tickSnapshot');
    expect(ticks).toHaveLength(2);
    if (ticks[0].kind === 'tickSnapshot' && ticks[1].kind === 'tickSnapshot') {
      expect(ticks[0].snapshot.tick).toBe(1);
      expect(ticks[1].snapshot.tick).toBe(21);
    }
  });

  it('counts tank-light separately from tank in the resource snapshot', () => {
    const production = new StubAgent('production');
    const player = new MultiAgentPlayer('enemy', { production });
    const ch = makeFakeChannel();
    attachInspector(player, { channelFactory: () => ch });

    player.tick(
      viewWithResources(1, {
        marines: 10,
        tanks: 4,
        tankLights: 7,
        medics: 2,
        supplyDepots: 5,
      }),
      1 / 20,
    );
    const ticks = ch.posted.filter((m) => m.kind === 'tickSnapshot');
    expect(ticks).toHaveLength(1);
    if (ticks[0].kind === 'tickSnapshot') {
      const a = ticks[0].snapshot.counts.army;
      expect(a.marines).toBe(10);
      expect(a.tanks).toBe(4);
      expect(a.tankLights).toBe(7);
      expect(a.medics).toBe(2);
      expect(a.total).toBe(23);
    }
  });

  it('embeds the latest ResourceSnapshot in snapshot-request replies', () => {
    const production = new StubAgent('production');
    const player = new MultiAgentPlayer('enemy', { production });
    const ch = makeFakeChannel();
    attachInspector(player, { channelFactory: () => ch });

    // Drive one tick so lastResources is populated.
    player.tick(
      viewWithResources(7, { minerals: 333, gas: 22, supplyDepots: 2, workers: 9 }),
      1 / 20,
    );
    ch.posted.length = 0;
    ch.receive({ kind: 'snapshot-request' });
    expect(ch.posted).toHaveLength(1);
    const reply = ch.posted[0];
    expect(reply.kind).toBe('snapshot');
    if (reply.kind === 'snapshot') {
      expect(reply.resources).toBeDefined();
      expect(reply.resources?.minerals).toBe(333);
      expect(reply.resources?.gas).toBe(22);
      expect(reply.resources?.counts.workers).toBe(9);
      expect(reply.resources?.counts.buildings.supplyDepots).toBe(2);
    }
  });

  it('omits resources from snapshot-request reply when no tick has run yet', () => {
    const production = new StubAgent('production');
    const player = new MultiAgentPlayer('enemy', { production });
    const ch = makeFakeChannel();
    attachInspector(player, { channelFactory: () => ch });

    ch.receive({ kind: 'snapshot-request' });
    const reply = ch.posted.find((m) => m.kind === 'snapshot');
    expect(reply).toBeDefined();
    if (reply !== undefined && reply.kind === 'snapshot') {
      expect(reply.resources).toBeUndefined();
    }
  });
});
