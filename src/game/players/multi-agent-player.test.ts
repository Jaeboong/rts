import { describe, expect, it, vi } from 'vitest';

import { CommanderAgent } from './agents/commander';
import { DEFAULT_DIRECTIVE } from './agents/types';
import type { Agent, AgentRunContext, Directive } from './agents/types';
import { MultiAgentPlayer } from './multi-agent-player';
import type {
  AICommand,
  CommandResult,
  GameView,
  LLMExchange,
} from './types';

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

function chatJson(content: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

const VALID_DIRECTIVE_JSON = JSON.stringify({
  armyTarget: { type: 'attackMove', pos: { x: 320, y: 480 } },
  expansionPriority: 'now',
  productionFocus: 'marine_mass',
  defensePosture: 'aggressive',
});

class StubAgent implements Agent {
  readonly name: string;
  readonly effort = 'medium' as const;
  cmds: AICommand[] = [];
  ticks = 0;
  receivedDirective: Directive | null = null;
  receivedResults: CommandResult[][] = [];
  constructor(name: string) {
    this.name = name;
  }
  tick(_now: number, ctx: AgentRunContext): readonly AICommand[] {
    this.ticks++;
    this.receivedDirective = ctx.directive;
    return this.cmds;
  }
  isInFlight(): boolean {
    return false;
  }
  recentExchanges(): readonly LLMExchange[] {
    return [];
  }
  onCommandResults(results: readonly CommandResult[]): void {
    this.receivedResults.push([...results]);
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

describe('MultiAgentPlayer (Phase 64-A scaffold)', () => {
  it('tick() returns empty array when constructed with all-null agents', () => {
    const p = new MultiAgentPlayer('enemy');
    const cmds = p.tick(emptyView(), 1 / 20);
    expect(cmds).toEqual([]);
  });

  it('starts with DEFAULT_DIRECTIVE held internally', () => {
    const p = new MultiAgentPlayer('enemy');
    expect(p.getDirective()).toBe(DEFAULT_DIRECTIVE);
  });

  it('setDirective updates the held directive', () => {
    const p = new MultiAgentPlayer('enemy');
    const next: Directive = {
      armyTarget: { type: 'attackMove', pos: { x: 1024, y: 2048 } },
      expansionPriority: 'now',
      productionFocus: 'marine_mass',
      defensePosture: 'aggressive',
      notes: 'push the natural',
      setAtTick: 1234,
    };
    p.setDirective(next);
    expect(p.getDirective()).toEqual(next);
  });

  it('recentExchanges returns empty when no agents wired', () => {
    const p = new MultiAgentPlayer('enemy');
    expect(p.recentExchanges()).toEqual([]);
  });

  it('exposes the documented Player surface (team + viewIntervalTicks)', () => {
    const p = new MultiAgentPlayer('enemy');
    expect(p.team).toBe('enemy');
    expect(p.viewIntervalTicks).toBe(5);
  });

  it('onCommandResults is a no-op (does not throw on empty results)', () => {
    const p = new MultiAgentPlayer('enemy');
    expect(() => p.onCommandResults([])).not.toThrow();
  });
});

describe('MultiAgentPlayer (Phase 64-D wiring)', () => {
  it('polls commander.latestDirective() each tick and updates the held directive', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchFn = (async () => chatJson(VALID_DIRECTIVE_JSON)) as typeof fetch;
    const commander = new CommanderAgent({
      fetchFn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    const production = new StubAgent('production');
    const combat = new StubAgent('combat');
    const p = new MultiAgentPlayer('enemy', { commander, production, combat });

    // First tick: commander has no parsed directive yet → held directive
    // remains DEFAULT. Production/Combat see DEFAULT.
    p.tick(emptyView(0), 1 / 20);
    expect(production.receivedDirective).toBe(DEFAULT_DIRECTIVE);
    expect(combat.receivedDirective).toBe(DEFAULT_DIRECTIVE);

    // Resolve the commander's mock fetch and re-tick.
    await flushMicrotasks();
    p.tick(emptyView(1), 1 / 20);
    expect(production.receivedDirective?.armyTarget).toEqual({
      type: 'attackMove',
      pos: { x: 320, y: 480 },
    });
    expect(combat.receivedDirective?.productionFocus).toBe('marine_mass');
  });

  it('routes onCommandResults slices to the agent that emitted each cmd', () => {
    const production = new StubAgent('production');
    const combat = new StubAgent('combat');
    const prodCmd: AICommand = { type: 'produce', buildingId: 5, unit: 'marine' };
    const combatCmd: AICommand = {
      type: 'attackMove',
      unitIds: [2],
      target: { x: 100, y: 100 },
    };
    production.cmds = [prodCmd];
    combat.cmds = [combatCmd];
    const p = new MultiAgentPlayer('enemy', { production, combat });
    const out = p.tick(emptyView(0), 1 / 20);
    expect(out).toHaveLength(2);

    const results: CommandResult[] = [
      { cmd: prodCmd, ok: true },
      { cmd: combatCmd, ok: false, reason: 'blocked' },
    ];
    p.onCommandResults(results);

    // Each agent saw its OWN command + result, not the sibling's.
    expect(production.receivedResults).toHaveLength(1);
    expect(production.receivedResults[0]).toEqual([{ cmd: prodCmd, ok: true }]);
    expect(combat.receivedResults).toHaveLength(1);
    expect(combat.receivedResults[0]).toEqual([
      { cmd: combatCmd, ok: false, reason: 'blocked' },
    ]);
  });

  it('aggregates recentExchanges from all wired agents', () => {
    const fetchFn = (async () => chatJson('[]')) as typeof fetch;
    const commander = new CommanderAgent({ fetchFn, nowFn: () => 0, systemPromptText: 'X' });
    const production = new StubAgent('production');
    const combat = new StubAgent('combat');
    const p = new MultiAgentPlayer('enemy', { commander, production, combat });
    // Trigger a commander request so it has at least one exchange.
    p.tick(emptyView(0), 1 / 20);
    const exchanges = p.recentExchanges();
    expect(exchanges.length).toBeGreaterThanOrEqual(1);
  });
});
