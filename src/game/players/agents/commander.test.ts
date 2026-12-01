import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GameView } from '../types';

import { CommanderAgent } from './commander';
import type { AgentRunContext } from './types';
import { DEFAULT_DIRECTIVE } from './types';

function makeView(overrides: Partial<GameView> = {}): GameView {
  return {
    tick: 0,
    resources: { minerals: 500, gas: 0 },
    myEntities: [
      { id: 1, kind: 'worker', team: 'enemy', pos: { x: 0, y: 0 }, hp: 40, maxHp: 40, commandType: 'gather' },
      { id: 2, kind: 'marine', team: 'enemy', pos: { x: 0, y: 0 }, hp: 60, maxHp: 60 },
      { id: 4, kind: 'commandCenter', team: 'enemy', pos: { x: 0, y: 0 }, hp: 1000, maxHp: 1000 },
    ],
    visibleEnemies: [
      { id: 99, kind: 'marine', team: 'player', pos: { x: 320, y: 320 }, hp: 60, maxHp: 60 },
      { id: 100, kind: 'commandCenter', team: 'player', pos: { x: 640, y: 640 }, hp: 1000, maxHp: 1000 },
    ],
    visibleResources: [
      { id: 200, kind: 'mineralNode', team: 'neutral', pos: { x: 0, y: 0 }, hp: 1500, maxHp: 1500 },
    ],
    mapInfo: { w: 128, h: 128, cellPx: 16 },
    ...overrides,
  };
}

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

function makeMockFetch(
  responder: (call: FetchCall) => Promise<Response>,
): { fn: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url, init });
    return responder({ url, init });
  }) as typeof fetch;
  return { fn, calls };
}

function chatJson(content: string, init: { status?: number } = {}): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content } }] }),
    {
      status: init.status ?? 200,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

function flushMicrotasks(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

function makeCtx(view: GameView): AgentRunContext {
  return { view, directive: DEFAULT_DIRECTIVE };
}

const VALID_DIRECTIVE_JSON = JSON.stringify({
  armyTarget: { type: 'attackMove', pos: { x: 320, y: 480 } },
  expansionPriority: 'soon',
  productionFocus: 'marine_mass',
  defensePosture: 'aggressive',
  notes: 'push the natural',
});

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('CommanderAgent — surface', () => {
  it('exposes name=commander, effort=high, isInFlight=false on construction', () => {
    const mock = makeMockFetch(async () => chatJson('{}'));
    const agent = new CommanderAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'TEST_SYSTEM_PROMPT',
    });
    expect(agent.name).toBe('commander');
    expect(agent.effort).toBe('high');
    expect(agent.isInFlight()).toBe(false);
    expect(agent.latestDirective()).toBeNull();
    expect(agent.directiveHistory()).toEqual([]);
  });
});

describe('CommanderAgent.tick — request body', () => {
  it('first tick fires a request with reasoning_effort=high', () => {
    const mock = makeMockFetch(async () => chatJson('{}'));
    const agent = new CommanderAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      model: 'openclaw/default',
      systemPromptText: 'TEST_SYSTEM_PROMPT',
    });
    const result = agent.tick(0, makeCtx(makeView()));
    expect(result).toEqual([]);
    expect(mock.calls).toHaveLength(1);
    const call = mock.calls[0];
    expect(call.url).toBe('/api/openclaw');
    expect(call.init?.method).toBe('POST');
    const body = JSON.parse(call.init?.body as string) as {
      model: string;
      messages: ReadonlyArray<{ role: string; content: string }>;
      reasoning_effort: string;
      stream: boolean;
    };
    expect(body.model).toBe('openclaw/default');
    expect(body.stream).toBe(false);
    expect(body.reasoning_effort).toBe('high');
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toBe('TEST_SYSTEM_PROMPT');
    expect(body.messages[1].role).toBe('user');
    expect(body.messages[1].content).toContain('Tick: 0');
  });
});

describe('CommanderAgent — chain-fire (no heartbeat)', () => {
  it('fires another request immediately after inFlight clears', async () => {
    const mock = makeMockFetch(async () => chatJson('{}'));
    const agent = new CommanderAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    agent.tick(0, makeCtx(makeView()));
    expect(mock.calls).toHaveLength(1);
    expect(agent.isInFlight()).toBe(true);
    await flushMicrotasks();
    expect(agent.isInFlight()).toBe(false);
    agent.tick(0, makeCtx(makeView()));
    expect(mock.calls).toHaveLength(2);
  });

  it('inFlight gate suppresses overlapping requests', () => {
    const mock = makeMockFetch(
      () => new Promise<Response>(() => { /* never resolves */ }),
    );
    const agent = new CommanderAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    agent.tick(0, makeCtx(makeView()));
    agent.tick(1, makeCtx(makeView()));
    agent.tick(2, makeCtx(makeView()));
    expect(mock.calls).toHaveLength(1);
  });
});

describe('CommanderAgent — directive parsing on response', () => {
  it('parses a valid directive object and sets latestDirective', async () => {
    const mock = makeMockFetch(async () => chatJson(VALID_DIRECTIVE_JSON));
    const agent = new CommanderAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    const view = makeView({ tick: 42 });
    expect(agent.tick(0, makeCtx(view))).toEqual([]);
    await flushMicrotasks();
    const d = agent.latestDirective();
    expect(d).not.toBeNull();
    expect(d?.armyTarget).toEqual({ type: 'attackMove', pos: { x: 320, y: 480 } });
    expect(d?.productionFocus).toBe('marine_mass');
    expect(d?.expansionPriority).toBe('soon');
    expect(d?.defensePosture).toBe('aggressive');
    expect(d?.notes).toBe('push the natural');
    // setAtTick reflects the tick at which the request was fired.
    expect(d?.setAtTick).toBe(42);
    // History contains the parsed directive.
    expect(agent.directiveHistory()).toHaveLength(1);
    expect(agent.directiveHistory()[0]).toEqual(d);
  });

  it('accepts a directive wrapped in an array', async () => {
    const arrayed = `[${VALID_DIRECTIVE_JSON}]`;
    const mock = makeMockFetch(async () => chatJson(arrayed));
    const agent = new CommanderAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    agent.tick(0, makeCtx(makeView()));
    await flushMicrotasks();
    const d = agent.latestDirective();
    expect(d).not.toBeNull();
    expect(d?.armyTarget).toEqual({ type: 'attackMove', pos: { x: 320, y: 480 } });
  });

  it('keeps the previous directive when the response is invalid JSON', async () => {
    let firstCall = true;
    const mock = makeMockFetch(async () =>
      firstCall
        ? ((firstCall = false), chatJson(VALID_DIRECTIVE_JSON))
        : chatJson('totally not json {{{'),
    );
    const agent = new CommanderAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    agent.tick(0, makeCtx(makeView()));
    await flushMicrotasks();
    const first = agent.latestDirective();
    expect(first).not.toBeNull();

    agent.tick(0, makeCtx(makeView()));
    await flushMicrotasks();
    const after = agent.latestDirective();
    // Second response was junk → latestDirective stays at the previous valid value.
    expect(after).toEqual(first);
    // Exchange records the parse-fail status.
    const exchanges = agent.recentExchanges();
    expect(exchanges.length).toBeGreaterThanOrEqual(2);
    const last = exchanges[0];
    expect(last.status).toBe('error');
    expect(last.error).toContain('invalid JSON');
  });

  it('keeps null directive when first response is malformed', async () => {
    const mock = makeMockFetch(async () => chatJson('{"armyTarget":42}'));
    const agent = new CommanderAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    agent.tick(0, makeCtx(makeView()));
    await flushMicrotasks();
    expect(agent.latestDirective()).toBeNull();
    const exchanges = agent.recentExchanges();
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0].status).toBe('error');
    expect(exchanges[0].error).toBeDefined();
  });
});

describe('CommanderAgent — emits no AICommands', () => {
  it('tick() always returns an empty array even after a valid directive arrives', async () => {
    const mock = makeMockFetch(async () => chatJson(VALID_DIRECTIVE_JSON));
    const agent = new CommanderAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    expect(agent.tick(0, makeCtx(makeView()))).toEqual([]);
    await flushMicrotasks();
    expect(agent.tick(0, makeCtx(makeView()))).toEqual([]);
    await flushMicrotasks();
    expect(agent.tick(0, makeCtx(makeView()))).toEqual([]);
  });
});
