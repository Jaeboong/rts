import { describe, expect, it } from 'vitest';

import type { Agent, AgentRunContext, Directive } from './agents/types';
import { CommanderAgent } from './agents/commander';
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

import type {
  InspectorMessage,
  InspectorMessageSnapshot,
} from '../../ai-inspector/types';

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
  pushExchange(e: LLMExchange): void {
    this.exchanges = [e, ...this.exchanges].slice(0, 10);
  }
}

function makeExchange(
  tick: number,
  status: LLMExchange['status'],
  parsedCount = 0,
): LLMExchange {
  return {
    tickAtRequest: tick,
    requestedAtMs: tick * 50,
    respondedAtMs: status === 'pending' ? null : tick * 50 + 100,
    prompt: `prompt @${tick}`,
    rawResponse: status === 'pending' ? null : `resp @${tick}`,
    parsedCount,
    status,
  };
}

describe('attachInspector — exchange diffing', () => {
  it('posts an exchange message when an agent grows its history', () => {
    const production = new StubAgent('production');
    const player = new MultiAgentPlayer('enemy', { production });
    const ch = makeFakeChannel();
    attachInspector(player, { channelFactory: () => ch });

    // Tick 1: agent hasn't fired yet → no exchange messages.
    player.tick(emptyView(1), 1 / 20);
    expect(ch.posted.filter((m) => m.kind === 'exchange')).toHaveLength(0);

    // Tick 2: agent records a pending exchange → broadcaster posts it.
    production.pushExchange(makeExchange(2, 'pending'));
    player.tick(emptyView(2), 1 / 20);
    const exchanges = ch.posted.filter((m) => m.kind === 'exchange');
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0].kind).toBe('exchange');
    if (exchanges[0].kind === 'exchange') {
      expect(exchanges[0].agent).toBe('production');
      expect(exchanges[0].exchange.tickAtRequest).toBe(2);
      expect(exchanges[0].exchange.status).toBe('pending');
    }
  });

  it('re-posts when an in-place mutation flips status pending → ok', () => {
    const production = new StubAgent('production');
    const player = new MultiAgentPlayer('enemy', { production });
    const ch = makeFakeChannel();
    attachInspector(player, { channelFactory: () => ch });

    const ex = makeExchange(5, 'pending');
    production.pushExchange(ex);
    player.tick(emptyView(5), 1 / 20);
    expect(ch.posted.filter((m) => m.kind === 'exchange')).toHaveLength(1);

    // Simulate the in-place mutation pattern (commander/production/combat
    // mutate the same record after the await resolves).
    const mutable = ex as { -readonly [K in keyof LLMExchange]: LLMExchange[K] };
    mutable.status = 'ok';
    mutable.parsedCount = 3;
    mutable.rawResponse = 'r';
    mutable.respondedAtMs = 999;

    player.tick(emptyView(6), 1 / 20);
    const exchanges = ch.posted.filter((m) => m.kind === 'exchange');
    expect(exchanges.length).toBeGreaterThanOrEqual(2);
    const last = exchanges[exchanges.length - 1];
    if (last.kind === 'exchange') {
      expect(last.exchange.status).toBe('ok');
      expect(last.exchange.tickAtRequest).toBe(5);
      expect(last.exchange.parsedCount).toBe(3);
    }
  });

  it('detects status flips on non-head exchanges (chain-fire interleave)', () => {
    // Regression for the head-only diff bug: a previous exchange can flip
    // pending → ok AFTER a newer exchange already took the head slot. Head
    // diffing would silently miss the flip; ledger diffing catches it.
    const production = new StubAgent('production');
    const player = new MultiAgentPlayer('enemy', { production });
    const ch = makeFakeChannel();
    attachInspector(player, { channelFactory: () => ch });

    // Tick 1: ex5 enters pending → broadcast (5-pending)
    const ex5 = makeExchange(5, 'pending');
    production.pushExchange(ex5);
    player.tick(emptyView(5), 1 / 20);

    // Between ticks: ex5 flips to ok AND a newer ex6 arrives at head.
    const mutable5 = ex5 as { -readonly [K in keyof LLMExchange]: LLMExchange[K] };
    mutable5.status = 'ok';
    mutable5.parsedCount = 2;
    production.pushExchange(makeExchange(6, 'pending'));

    // Tick 2: hook should broadcast BOTH the ex5 flip AND the new ex6.
    player.tick(emptyView(6), 1 / 20);
    const exchanges = ch.posted.filter((m) => m.kind === 'exchange');
    expect(exchanges).toHaveLength(3);
    if (exchanges[0].kind === 'exchange') {
      expect(exchanges[0].exchange.tickAtRequest).toBe(5);
      expect(exchanges[0].exchange.status).toBe('pending');
    }
    // Order in tick 2 broadcast: oldest → newest (5-ok before 6-pending)
    if (exchanges[1].kind === 'exchange') {
      expect(exchanges[1].exchange.tickAtRequest).toBe(5);
      expect(exchanges[1].exchange.status).toBe('ok');
    }
    if (exchanges[2].kind === 'exchange') {
      expect(exchanges[2].exchange.tickAtRequest).toBe(6);
      expect(exchanges[2].exchange.status).toBe('pending');
    }
  });

  it('does NOT re-post when neither tickAtRequest nor status changed', () => {
    const production = new StubAgent('production');
    const player = new MultiAgentPlayer('enemy', { production });
    const ch = makeFakeChannel();
    attachInspector(player, { channelFactory: () => ch });

    production.pushExchange(makeExchange(1, 'ok'));
    player.tick(emptyView(1), 1 / 20);
    player.tick(emptyView(2), 1 / 20);
    player.tick(emptyView(3), 1 / 20);
    expect(ch.posted.filter((m) => m.kind === 'exchange')).toHaveLength(1);
  });
});

describe('attachInspector — inflight diffing', () => {
  it('emits inflight messages only when the value changes', () => {
    const combat = new StubAgent('combat');
    const player = new MultiAgentPlayer('enemy', { combat });
    const ch = makeFakeChannel();
    attachInspector(player, { channelFactory: () => ch });

    combat.inFlightFlag = false;
    player.tick(emptyView(1), 1 / 20);
    expect(ch.posted.filter((m) => m.kind === 'inflight')).toHaveLength(0);

    combat.inFlightFlag = true;
    player.tick(emptyView(2), 1 / 20);
    let inflight = ch.posted.filter((m) => m.kind === 'inflight');
    expect(inflight).toHaveLength(1);
    if (inflight[0].kind === 'inflight') {
      expect(inflight[0].agent).toBe('combat');
      expect(inflight[0].inFlight).toBe(true);
    }

    combat.inFlightFlag = true;
    player.tick(emptyView(3), 1 / 20);
    expect(ch.posted.filter((m) => m.kind === 'inflight')).toHaveLength(1);

    combat.inFlightFlag = false;
    player.tick(emptyView(4), 1 / 20);
    inflight = ch.posted.filter((m) => m.kind === 'inflight');
    expect(inflight).toHaveLength(2);
    if (inflight[1].kind === 'inflight') {
      expect(inflight[1].inFlight).toBe(false);
    }
  });
});

describe('attachInspector — directive diffing', () => {
  it('posts a directive message when commander.latestDirective().setAtTick changes', () => {
    let directive: Directive | null = null;
    const fakeCommander: CommanderAgent = Object.assign(
      Object.create(CommanderAgent.prototype) as CommanderAgent,
      {
        name: 'commander',
        effort: 'high',
        tick: () => [],
        isInFlight: () => false,
        recentExchanges: () => [],
        latestDirective: () => directive,
        directiveHistory: () => [],
      },
    );
    const player = new MultiAgentPlayer('enemy', { commander: fakeCommander });
    const ch = makeFakeChannel();
    attachInspector(player, { channelFactory: () => ch });

    player.tick(emptyView(1), 1 / 20);
    expect(ch.posted.filter((m) => m.kind === 'directive')).toHaveLength(0);

    directive = {
      armyTarget: { type: 'idle' },
      expansionPriority: 'now',
      productionFocus: 'balanced',
      defensePosture: 'neutral',
      setAtTick: 10,
    };
    player.tick(emptyView(2), 1 / 20);
    let dirMsgs = ch.posted.filter((m) => m.kind === 'directive');
    expect(dirMsgs).toHaveLength(1);
    if (dirMsgs[0].kind === 'directive') {
      expect(dirMsgs[0].setAtTick).toBe(10);
      expect(dirMsgs[0].directive.expansionPriority).toBe('now');
    }

    // Same setAtTick → no re-post.
    player.tick(emptyView(3), 1 / 20);
    expect(ch.posted.filter((m) => m.kind === 'directive')).toHaveLength(1);

    // New setAtTick → re-post.
    directive = { ...directive, setAtTick: 20, productionFocus: 'tank_push' };
    player.tick(emptyView(4), 1 / 20);
    dirMsgs = ch.posted.filter((m) => m.kind === 'directive');
    expect(dirMsgs).toHaveLength(2);
    if (dirMsgs[1].kind === 'directive') {
      expect(dirMsgs[1].setAtTick).toBe(20);
    }
  });
});

describe('attachInspector — snapshot-request', () => {
  it('replies with a full snapshot from the per-agent ring', () => {
    const production = new StubAgent('production');
    const combat = new StubAgent('combat');
    const player = new MultiAgentPlayer('enemy', { production, combat });
    const ch = makeFakeChannel();
    attachInspector(player, { channelFactory: () => ch });

    production.pushExchange(makeExchange(1, 'ok', 2));
    production.pushExchange(makeExchange(2, 'pending'));
    player.tick(emptyView(2), 1 / 20);
    combat.inFlightFlag = true;
    player.tick(emptyView(3), 1 / 20);

    ch.posted.length = 0;
    ch.receive({ kind: 'snapshot-request' });

    expect(ch.posted).toHaveLength(1);
    const snap = ch.posted[0];
    expect(snap.kind).toBe('snapshot');
    if (snap.kind === 'snapshot') {
      expect(snap.tick).toBe(3);
      const prod = snap.perAgent.find((a) => a.agent === 'production');
      const cmb = snap.perAgent.find((a) => a.agent === 'combat');
      expect(prod).toBeDefined();
      expect(cmb).toBeDefined();
      expect(prod?.recentExchanges.length).toBeGreaterThanOrEqual(1);
      expect(cmb?.inFlight).toBe(true);
    }
  });

  it('caps the per-agent ring at the configured size', () => {
    const production = new StubAgent('production');
    const player = new MultiAgentPlayer('enemy', { production });
    const ch = makeFakeChannel();
    attachInspector(player, { ringSize: 3, channelFactory: () => ch });

    for (let i = 1; i <= 6; i++) {
      production.pushExchange(makeExchange(i, 'ok', 1));
      player.tick(emptyView(i), 1 / 20);
    }
    ch.posted.length = 0;
    ch.receive({ kind: 'snapshot-request' });
    const snap = ch.posted[0] as InspectorMessageSnapshot;
    expect(snap.kind).toBe('snapshot');
    const prod = snap.perAgent.find((a) => a.agent === 'production');
    expect(prod?.recentExchanges).toHaveLength(3);
  });
});

// Phase 68-E tickSnapshot tests live in ./inspector-broadcast-tick.test.ts to
// keep this file under the project's 500-line ceiling.

describe('attachInspector — detach', () => {
  it('stops further posts after detach() and closes the channel', () => {
    const production = new StubAgent('production');
    const player = new MultiAgentPlayer('enemy', { production });
    const ch = makeFakeChannel();
    const handle = attachInspector(player, { channelFactory: () => ch });

    production.pushExchange(makeExchange(1, 'ok'));
    player.tick(emptyView(1), 1 / 20);
    const before = ch.posted.length;
    expect(before).toBeGreaterThan(0);

    handle.detach();
    expect(ch.closed).toBe(true);

    production.pushExchange(makeExchange(2, 'ok'));
    player.tick(emptyView(2), 1 / 20);
    expect(ch.posted.length).toBe(before);
  });
});
