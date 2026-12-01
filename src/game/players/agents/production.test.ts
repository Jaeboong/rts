import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GameView } from '../types';

import { ProductionAgent } from './production';
import type { AgentRunContext } from './types';
import { DEFAULT_DIRECTIVE } from './types';

function makeView(overrides: Partial<GameView> = {}): GameView {
  return {
    tick: 0,
    resources: { minerals: 500, gas: 0 },
    myEntities: [
      // Worker — production agent's main commandable unit.
      {
        id: 1,
        kind: 'worker',
        team: 'enemy',
        pos: { x: 0, y: 0 },
        hp: 40,
        maxHp: 40,
        commandType: 'gather',
      },
      // Marine — military, must NOT be commandable by production.
      { id: 2, kind: 'marine', team: 'enemy', pos: { x: 0, y: 0 }, hp: 60, maxHp: 60 },
      // Tank — military.
      { id: 3, kind: 'tank', team: 'enemy', pos: { x: 32, y: 32 }, hp: 150, maxHp: 150 },
      // CommandCenter — production (worker source). Cancellable + commandable.
      { id: 4, kind: 'commandCenter', team: 'enemy', pos: { x: 0, y: 0 }, hp: 1000, maxHp: 1000 },
      // Barracks — production building, cancel/produce target.
      { id: 5, kind: 'barracks', team: 'enemy', pos: { x: 64, y: 0 }, hp: 800, maxHp: 800 },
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

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('ProductionAgent — surface', () => {
  it('exposes name=production, effort=medium, isInFlight=false on construction', () => {
    const mock = makeMockFetch(async () => chatJson('[]'));
    const agent = new ProductionAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'TEST_SYSTEM_PROMPT',
    });
    expect(agent.name).toBe('production');
    expect(agent.effort).toBe('medium');
    expect(agent.isInFlight()).toBe(false);
  });
});

describe('ProductionAgent.tick — request body', () => {
  it('first tick fires a request with system+user messages and reasoning_effort=medium', () => {
    const mock = makeMockFetch(async () => chatJson('[]'));
    const agent = new ProductionAgent({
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
    expect(body.reasoning_effort).toBe('medium');
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toBe('TEST_SYSTEM_PROMPT');
    expect(body.messages[1].role).toBe('user');
    expect(body.messages[1].content).toContain('Tick: 0');
    expect(body.messages[1].content).toContain('My workers');
    expect(body.messages[1].content).toContain('My buildings');
    expect(body.messages[1].content).toContain('My military');
  });
});

describe('ProductionAgent — chain-fire (no heartbeat)', () => {
  it('fires another request immediately after inFlight clears', async () => {
    const mock = makeMockFetch(async () => chatJson('[]'));
    const agent = new ProductionAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    agent.tick(0, makeCtx(makeView()));
    expect(mock.calls).toHaveLength(1);
    expect(agent.isInFlight()).toBe(true);
    await flushMicrotasks();
    expect(agent.isInFlight()).toBe(false);
    // Same `now` value — proves there is no heartbeat throttle; only the
    // inFlight gate matters. A heartbeated agent would suppress the second call.
    agent.tick(0, makeCtx(makeView()));
    expect(mock.calls).toHaveLength(2);
  });

  it('inFlight gate suppresses overlapping requests', () => {
    const mock = makeMockFetch(
      () => new Promise<Response>(() => { /* never resolves */ }),
    );
    const agent = new ProductionAgent({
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

describe('ProductionAgent — buffer drain', () => {
  it('drains parsed production commands on the tick after the response resolves', async () => {
    const mock = makeMockFetch(async () =>
      chatJson('[{"type":"produce","buildingId":4,"unit":"worker"}]'),
    );
    const agent = new ProductionAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    expect(agent.tick(0, makeCtx(makeView()))).toEqual([]);
    await flushMicrotasks();
    const drained = agent.tick(0, makeCtx(makeView()));
    expect(drained).toEqual([
      { type: 'produce', buildingId: 4, unit: 'worker' },
    ]);
  });
});

describe('ProductionAgent — domain filter', () => {
  it('passes production commands; drops military commands and records reasons', async () => {
    // Pack a mixed batch:
    //   produce barracks→marine → ALLOW (production-domain)
    //   gather worker→node → ALLOW
    //   attackMove [marine 2] → REJECT (military)
    //   cancel marine 2 → REJECT (military)
    //   cancel barracks 5 → ALLOW (own non-military)
    const view = makeView();
    const responseBody = JSON.stringify([
      { type: 'produce', buildingId: 5, unit: 'marine' },
      { type: 'gather', unitIds: [1], nodeId: 200 },
      { type: 'attackMove', unitIds: [2], target: { x: 320, y: 320 } },
      { type: 'cancel', entityId: 2 },
      { type: 'cancel', entityId: 5 },
    ]);
    const mock = makeMockFetch(async () => chatJson(responseBody));
    const agent = new ProductionAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    agent.tick(0, makeCtx(view));
    await flushMicrotasks();
    const drained = agent.tick(0, makeCtx(view));
    // Three production-domain commands pass.
    expect(drained).toHaveLength(3);
    expect(drained[0]).toEqual({ type: 'produce', buildingId: 5, unit: 'marine' });
    expect(drained[1]).toEqual({ type: 'gather', unitIds: [1], nodeId: 200 });
    expect(drained[2]).toEqual({ type: 'cancel', entityId: 5 });

    // Two rejections appear in decision history with the spec'd reasons.
    const decisions = agent.recentDecisions();
    expect(decisions).toHaveLength(1);
    const reasons = decisions[0].results.map((r) => r.reason);
    expect(reasons).toContain('production agent cannot command military units');
    expect(reasons).toContain('production agent cannot cancel military units');
    // Decision history records ONLY rejections, not the accepted passes.
    expect(decisions[0].results).toHaveLength(2);
    for (const r of decisions[0].results) expect(r.ok).toBe(false);
  });
});

describe('ProductionAgent — directive fallback', () => {
  it('does not crash when directive.setAtTick === -1 (default)', () => {
    const mock = makeMockFetch(async () => chatJson('[]'));
    const agent = new ProductionAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    expect(() => agent.tick(0, makeCtx(makeView()))).not.toThrow();
    expect(mock.calls).toHaveLength(1);
    const body = JSON.parse(mock.calls[0].init?.body as string) as {
      messages: ReadonlyArray<{ content: string }>;
    };
    // The user prompt's directive section emits the documented sentinel line
    // when no Commander has pushed yet — proves the agent renders defaults
    // safely.
    expect(body.messages[1].content).toContain('no directive yet');
  });
});

describe('ProductionAgent — production prompt hides military details', () => {
  it('user prompt enumerates workers/buildings but only counts military', async () => {
    // View has 2 workers, 1 marine, 1 tank, 1 barracks.
    const view = makeView({
      myEntities: [
        { id: 71, kind: 'worker', team: 'enemy', pos: { x: 0, y: 0 }, hp: 40, maxHp: 40 },
        { id: 72, kind: 'worker', team: 'enemy', pos: { x: 0, y: 0 }, hp: 40, maxHp: 40 },
        { id: 80, kind: 'marine', team: 'enemy', pos: { x: 32, y: 0 }, hp: 60, maxHp: 60 },
        { id: 81, kind: 'tank', team: 'enemy', pos: { x: 32, y: 0 }, hp: 150, maxHp: 150 },
        { id: 90, kind: 'barracks', team: 'enemy', pos: { x: 0, y: 0 }, hp: 800, maxHp: 800 },
      ],
      visibleEnemies: [],
    });
    const mock = makeMockFetch(async () => chatJson('[]'));
    const agent = new ProductionAgent({
      fetchFn: mock.fn,
      nowFn: () => 0,
      systemPromptText: 'X',
    });
    agent.tick(0, makeCtx(view));
    const body = JSON.parse(mock.calls[0].init?.body as string) as {
      messages: ReadonlyArray<{ content: string }>;
    };
    const prompt = body.messages[1].content;
    // Workers + buildings enumerated by id.
    expect(prompt).toMatch(/id=71\b/);
    expect(prompt).toMatch(/id=72\b/);
    expect(prompt).toMatch(/id=90\b/);
    // Military IDs absent — only counts.
    expect(prompt).not.toMatch(/id=80\b/);
    expect(prompt).not.toMatch(/id=81\b/);
    // Count summary present.
    expect(prompt).toContain('My military: marines=1, tanks=1, tank-lights=0, medics=0');
  });
});
