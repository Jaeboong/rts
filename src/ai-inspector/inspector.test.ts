import { describe, expect, it } from 'vitest';

import type { Directive } from '../game/players/agents/types';
import type { LLMExchange } from '../game/players/types';

import {
  applyDirective,
  applyExchange,
  applyInflight,
  applySnapshot,
  initLayout,
  setConnected,
} from './render';
import type {
  InspectorMessageDirective,
  InspectorMessageExchange,
  InspectorMessageInflight,
  InspectorMessageSnapshot,
} from './types';

function makeRoot(): HTMLElement {
  const root = document.createElement('div');
  root.id = 'ai-inspector-root';
  // Parent so the footer attach works.
  const parent = document.createElement('div');
  parent.appendChild(root);
  document.body.appendChild(parent);
  return root;
}

function makeExchange(
  tick: number,
  status: LLMExchange['status'],
  parsedCount = 0,
  rawResponse: string | null = 'response text',
): LLMExchange {
  return {
    tickAtRequest: tick,
    requestedAtMs: tick * 50,
    respondedAtMs: status === 'pending' ? null : tick * 50 + 200,
    prompt: `prompt @${tick}`,
    rawResponse,
    parsedCount,
    status,
  };
}

const SAMPLE_DIRECTIVE: Directive = {
  armyTarget: { type: 'attackMove', pos: { x: 320, y: 480 } },
  expansionPriority: 'now',
  productionFocus: 'marine_mass',
  defensePosture: 'aggressive',
  notes: 'push the natural',
  setAtTick: 25,
};

describe('initLayout', () => {
  it('creates 6 panels (3 cols × 2 rows)', () => {
    const root = makeRoot();
    initLayout(root);
    const panels = root.querySelectorAll('.panel');
    expect(panels).toHaveLength(6);
  });

  it('creates one top + one bottom panel per agent', () => {
    const root = makeRoot();
    initLayout(root);
    for (const agent of ['commander', 'production', 'combat'] as const) {
      const top = root.querySelector(`.panel[data-agent="${agent}"][data-row="top"]`);
      const bot = root.querySelector(`.panel[data-agent="${agent}"][data-row="bottom"]`);
      expect(top).not.toBeNull();
      expect(bot).not.toBeNull();
    }
  });

  it('each top panel has an inflight dot defaulted to false', () => {
    const root = makeRoot();
    initLayout(root);
    const dots = root.querySelectorAll('.panel[data-row="top"] .inflight-dot');
    expect(dots).toHaveLength(3);
    for (const dot of dots) {
      const inflight = (dot as HTMLElement).dataset.inflight;
      expect(inflight).toBe('false');
    }
  });
});

describe('applySnapshot', () => {
  it('populates exchange panels from snapshot.perAgent', () => {
    const root = makeRoot();
    const state = initLayout(root);
    const snap: InspectorMessageSnapshot = {
      kind: 'snapshot',
      tick: 100,
      directive: SAMPLE_DIRECTIVE,
      perAgent: [
        {
          agent: 'production',
          recentExchanges: [makeExchange(10, 'ok', 2), makeExchange(11, 'pending')],
          inFlight: true,
        },
        {
          agent: 'combat',
          recentExchanges: [makeExchange(15, 'error', 0, null)],
          inFlight: false,
        },
      ],
    };
    applySnapshot(state, snap);

    const prodExchanges = root.querySelectorAll(
      '.panel[data-agent="production"][data-row="top"] .exchange',
    );
    expect(prodExchanges).toHaveLength(2);
    const cmbExchanges = root.querySelectorAll(
      '.panel[data-agent="combat"][data-row="top"] .exchange',
    );
    expect(cmbExchanges).toHaveLength(1);

    // Inflight dots reflect snapshot.
    const prodDot = root.querySelector(
      '.panel[data-agent="production"][data-row="top"] .inflight-dot',
    ) as HTMLElement;
    expect(prodDot.dataset.inflight).toBe('true');
    const cmbDot = root.querySelector(
      '.panel[data-agent="combat"][data-row="top"] .inflight-dot',
    ) as HTMLElement;
    expect(cmbDot.dataset.inflight).toBe('false');
  });

  it('renders the directive in the commander bottom panel', () => {
    const root = makeRoot();
    const state = initLayout(root);
    const snap: InspectorMessageSnapshot = {
      kind: 'snapshot',
      tick: 0,
      directive: SAMPLE_DIRECTIVE,
      perAgent: [],
    };
    applySnapshot(state, snap);
    const dl = root.querySelector(
      '.panel[data-agent="commander"][data-row="bottom"] .directive-grid',
    );
    expect(dl).not.toBeNull();
    const text = dl?.textContent ?? '';
    expect(text).toContain('marine_mass');
    expect(text).toContain('aggressive');
    expect(text).toContain('push the natural');
  });

  it('shows an empty-state message when no exchanges', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applySnapshot(state, {
      kind: 'snapshot',
      tick: 0,
      directive: null,
      perAgent: [
        { agent: 'commander', recentExchanges: [], inFlight: false },
        { agent: 'production', recentExchanges: [], inFlight: false },
        { agent: 'combat', recentExchanges: [], inFlight: false },
      ],
    });
    const empties = root.querySelectorAll(
      '.panel[data-row="top"] .exchange-empty',
    );
    expect(empties).toHaveLength(3);
  });

  it('renders TO PRODUCTION and TO COMBAT projection sub-sections in commander bottom panel', () => {
    const root = makeRoot();
    const state = initLayout(root);
    const snap: InspectorMessageSnapshot = {
      kind: 'snapshot',
      tick: 0,
      directive: SAMPLE_DIRECTIVE,
      perAgent: [],
    };
    applySnapshot(state, snap);
    const toProduction = root.querySelector(
      '.panel[data-agent="commander"][data-row="bottom"] .directive-section[data-section="to-production"]',
    );
    expect(toProduction).not.toBeNull();
    const toProdText = toProduction?.textContent ?? '';
    expect(toProdText).toContain('TO PRODUCTION');
    expect(toProdText).toContain('marine_mass');
    expect(toProdText).toContain('now');
    expect(toProdText).toContain('aggressive');

    const toCombat = root.querySelector(
      '.panel[data-agent="commander"][data-row="bottom"] .directive-section[data-section="to-combat"]',
    );
    expect(toCombat).not.toBeNull();
    const toCombatText = toCombat?.textContent ?? '';
    expect(toCombatText).toContain('TO COMBAT');
    expect(toCombatText).toContain('attackMove(px=320,y=480)');
    expect(toCombatText).toContain('aggressive');
  });

  it('omits stagingPos and harassTarget lines when directive has no such fields (68-B forward-compat)', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applySnapshot(state, {
      kind: 'snapshot',
      tick: 0,
      directive: SAMPLE_DIRECTIVE,
      perAgent: [],
    });
    const toCombat = root.querySelector(
      '.panel[data-agent="commander"][data-row="bottom"] .directive-section[data-section="to-combat"]',
    );
    const text = toCombat?.textContent ?? '';
    expect(text).not.toContain('stagingPos');
    expect(text).not.toContain('harassTarget');
  });

  it('omits buildHub line when directive has no buildHub set', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applySnapshot(state, {
      kind: 'snapshot',
      tick: 0,
      directive: SAMPLE_DIRECTIVE,
      perAgent: [],
    });
    const toProduction = root.querySelector(
      '.panel[data-agent="commander"][data-row="bottom"] .directive-section[data-section="to-production"]',
    );
    const text = toProduction?.textContent ?? '';
    expect(text).not.toContain('buildHub');
  });

  it('renders buildHub line in TO PRODUCTION when directive has buildHub set', () => {
    const root = makeRoot();
    const state = initLayout(root);
    const directiveWithHub: Directive = {
      ...SAMPLE_DIRECTIVE,
      buildHub: { cellX: 12, cellY: 30 },
    };
    applySnapshot(state, {
      kind: 'snapshot',
      tick: 0,
      directive: directiveWithHub,
      perAgent: [],
    });
    const toProduction = root.querySelector(
      '.panel[data-agent="commander"][data-row="bottom"] .directive-section[data-section="to-production"]',
    );
    const text = toProduction?.textContent ?? '';
    expect(text).toContain('buildHub');
    expect(text).toContain('cellX=12');
    expect(text).toContain('cellY=30');
  });
});

describe('applyExchange', () => {
  it('appends a new exchange to the right agent column', () => {
    const root = makeRoot();
    const state = initLayout(root);
    const msg: InspectorMessageExchange = {
      kind: 'exchange',
      agent: 'combat',
      exchange: makeExchange(7, 'ok', 4),
    };
    applyExchange(state, msg);

    const exchanges = root.querySelectorAll(
      '.panel[data-agent="combat"][data-row="top"] .exchange',
    );
    expect(exchanges).toHaveLength(1);
    const status = exchanges[0].querySelector('.status');
    expect(status?.textContent).toBe('ok');
    expect(exchanges[0].getAttribute('data-tick')).toBe('7');

    // Other panels untouched.
    const prodExchanges = root.querySelectorAll(
      '.panel[data-agent="production"][data-row="top"] .exchange',
    );
    expect(prodExchanges).toHaveLength(0);
  });

  it('replaces an existing exchange when the same tick arrives with a new status', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applyExchange(state, {
      kind: 'exchange',
      agent: 'production',
      exchange: makeExchange(3, 'pending', 0, null),
    });
    expect(
      root.querySelectorAll('.panel[data-agent="production"][data-row="top"] .exchange'),
    ).toHaveLength(1);

    applyExchange(state, {
      kind: 'exchange',
      agent: 'production',
      exchange: makeExchange(3, 'ok', 2),
    });
    const exchanges = root.querySelectorAll(
      '.panel[data-agent="production"][data-row="top"] .exchange',
    );
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0].getAttribute('data-status')).toBe('ok');
    expect(exchanges[0].querySelector('.status')?.textContent).toBe('ok');
  });
});

describe('applyDirective', () => {
  it('updates the directive display in the commander bottom panel', () => {
    const root = makeRoot();
    const state = initLayout(root);
    const msg: InspectorMessageDirective = {
      kind: 'directive',
      directive: SAMPLE_DIRECTIVE,
      setAtTick: 25,
    };
    applyDirective(state, msg);
    const dl = root.querySelector(
      '.panel[data-agent="commander"][data-row="bottom"] .directive-grid',
    );
    expect(dl).not.toBeNull();
    const text = dl?.textContent ?? '';
    expect(text).toContain('attack-move');
    expect(text).toContain('marine_mass');
    expect(text).toContain('25');
  });
});

describe('applyInflight', () => {
  it('toggles the inflight indicator on the named agent', () => {
    const root = makeRoot();
    const state = initLayout(root);
    const dot = root.querySelector(
      '.panel[data-agent="combat"][data-row="top"] .inflight-dot',
    ) as HTMLElement;
    expect(dot.dataset.inflight).toBe('false');

    const msg: InspectorMessageInflight = {
      kind: 'inflight',
      agent: 'combat',
      inFlight: true,
    };
    applyInflight(state, msg);
    expect(dot.dataset.inflight).toBe('true');

    applyInflight(state, { kind: 'inflight', agent: 'combat', inFlight: false });
    expect(dot.dataset.inflight).toBe('false');
  });

  it('only affects the named agent (cross-talk check)', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applyInflight(state, { kind: 'inflight', agent: 'production', inFlight: true });
    const prodDot = root.querySelector(
      '.panel[data-agent="production"][data-row="top"] .inflight-dot',
    ) as HTMLElement;
    const cmbDot = root.querySelector(
      '.panel[data-agent="combat"][data-row="top"] .inflight-dot',
    ) as HTMLElement;
    expect(prodDot.dataset.inflight).toBe('true');
    expect(cmbDot.dataset.inflight).toBe('false');
  });
});

describe('setConnected', () => {
  it('updates the footer connection indicator', () => {
    const root = makeRoot();
    const state = initLayout(root);
    expect(state.footer.dataset.connected).toBe('false');
    setConnected(state, true);
    expect(state.footer.dataset.connected).toBe('true');
    expect(state.footer.textContent).toContain('connected');
  });
});
