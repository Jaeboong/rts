import { describe, expect, it } from 'vitest';

import {
  applySnapshot,
  applyTickSnapshot,
  initLayout,
} from './render';
import type {
  InspectorMessageSnapshot,
  InspectorMessageTickSnapshot,
  ResourceSnapshot,
} from './types';

function makeRoot(): HTMLElement {
  const root = document.createElement('div');
  root.id = 'ai-inspector-root';
  // Parent so the footer attach works (initLayout appends footer to root.parentElement).
  const parent = document.createElement('div');
  parent.appendChild(root);
  document.body.appendChild(parent);
  return root;
}

function makeResourceSnapshot(overrides: Partial<ResourceSnapshot> = {}): ResourceSnapshot {
  const base: ResourceSnapshot = {
    tick: 14090,
    minerals: 1240,
    gas: 85,
    mineralsPerMin: 120,
    gasPerMin: 8,
    counts: {
      workers: 18,
      army: { marines: 80, tanks: 12, tankLights: 30, medics: 3, total: 125 },
      buildings: {
        commandCenters: 1,
        supplyDepots: 5,
        barracks: 2,
        factories: 1,
        turrets: 0,
        refineries: 0,
        total: 9,
      },
    },
  };
  return { ...base, ...overrides };
}

describe('Phase 68-E — resource panel layout', () => {
  it('mounts the resource panel above the agent grid in #ai-inspector-root', () => {
    const root = makeRoot();
    initLayout(root);
    const panel = root.querySelector('.resource-panel');
    expect(panel).not.toBeNull();
    const grid = root.querySelector('.agent-grid');
    expect(grid).not.toBeNull();
    // Resource panel must precede the agent grid in DOM order so it renders
    // at the top of the page.
    expect(root.firstElementChild).toBe(panel);
  });

  it('renders all 6 agent panels inside .agent-grid (existing behavior preserved)', () => {
    const root = makeRoot();
    initLayout(root);
    const panels = root.querySelectorAll('.agent-grid .panel');
    expect(panels).toHaveLength(6);
  });
});

describe('applyTickSnapshot', () => {
  it('renders Minerals/Gas with current values and signed per-min income', () => {
    const root = makeRoot();
    const state = initLayout(root);
    const msg: InspectorMessageTickSnapshot = {
      kind: 'tickSnapshot',
      snapshot: makeResourceSnapshot(),
    };
    applyTickSnapshot(state, msg);
    const panel = root.querySelector('.resource-panel');
    expect(panel).not.toBeNull();
    const text = panel?.textContent ?? '';
    expect(text).toContain('Minerals:');
    expect(text).toContain('1240');
    expect(text).toContain('+120/min');
    expect(text).toContain('Gas:');
    expect(text).toContain('85');
    expect(text).toContain('+8/min');
  });

  it('flags low gas income with the resource-warning class and a ⚠️ low marker', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applyTickSnapshot(state, {
      kind: 'tickSnapshot',
      snapshot: makeResourceSnapshot({ gasPerMin: 8 }),
    });
    const gasIncome = root.querySelector(
      '.resource-row[data-metric="gas"] .resource-income',
    );
    expect(gasIncome?.textContent).toContain('low');
    expect(gasIncome?.classList.contains('resource-warning')).toBe(true);
  });

  it('does NOT flag gas income when above the low threshold', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applyTickSnapshot(state, {
      kind: 'tickSnapshot',
      snapshot: makeResourceSnapshot({ gasPerMin: 60 }),
    });
    const gasIncome = root.querySelector(
      '.resource-row[data-metric="gas"] .resource-income',
    );
    expect(gasIncome?.textContent ?? '').not.toContain('low');
    expect(gasIncome?.classList.contains('resource-warning')).toBe(false);
  });

  it('renders the Workers row with saturation "room for more" when ≤ depots×6', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applyTickSnapshot(state, {
      kind: 'tickSnapshot',
      snapshot: makeResourceSnapshot({
        counts: {
          workers: 18,
          army: { marines: 0, tanks: 0, tankLights: 0, medics: 0, total: 0 },
          buildings: {
            commandCenters: 1,
            supplyDepots: 5,
            barracks: 0,
            factories: 0,
            turrets: 0,
            refineries: 0,
            total: 6,
          },
        },
      }),
    });
    const sat = root.querySelector(
      '.resource-row[data-metric="workers"] .resource-saturation',
    );
    expect(sat?.textContent).toContain('saturation: 30');
    expect(sat?.textContent).toContain('room for more');
    expect(sat?.classList.contains('resource-critical')).toBe(false);
  });

  it('flags OVER-SATURATED workers (workers=40, depots=5 → cap=30) with resource-critical', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applyTickSnapshot(state, {
      kind: 'tickSnapshot',
      snapshot: makeResourceSnapshot({
        counts: {
          workers: 40,
          army: { marines: 0, tanks: 0, tankLights: 0, medics: 0, total: 0 },
          buildings: {
            commandCenters: 1,
            supplyDepots: 5,
            barracks: 0,
            factories: 0,
            turrets: 0,
            refineries: 0,
            total: 6,
          },
        },
      }),
    });
    const sat = root.querySelector(
      '.resource-row[data-metric="workers"] .resource-saturation',
    );
    expect(sat?.textContent).toContain('saturation: 30');
    expect(sat?.textContent).toContain('OVER');
    expect(sat?.classList.contains('resource-critical')).toBe(true);
  });

  it('flags zero-depot case as critical regardless of worker count', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applyTickSnapshot(state, {
      kind: 'tickSnapshot',
      snapshot: makeResourceSnapshot({
        counts: {
          workers: 4,
          army: { marines: 0, tanks: 0, tankLights: 0, medics: 0, total: 0 },
          buildings: {
            commandCenters: 1,
            supplyDepots: 0,
            barracks: 0,
            factories: 0,
            turrets: 0,
            refineries: 0,
            total: 1,
          },
        },
      }),
    });
    const sat = root.querySelector(
      '.resource-row[data-metric="workers"] .resource-saturation',
    );
    expect(sat?.textContent).toContain('saturation: 0');
    expect(sat?.textContent).toContain('no depots');
    expect(sat?.classList.contains('resource-critical')).toBe(true);
  });

  it('renders Buildings breakdown and Military breakdown lines', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applyTickSnapshot(state, { kind: 'tickSnapshot', snapshot: makeResourceSnapshot() });
    const buildingsRow = root.querySelector('.resource-row[data-metric="buildings"]');
    const buildingsText = buildingsRow?.textContent ?? '';
    expect(buildingsText).toContain('CCs:1');
    expect(buildingsText).toContain('depots:5');
    expect(buildingsText).toContain('barracks:2');
    expect(buildingsText).toContain('factories:1');
    expect(buildingsText).toContain('refineries:0');
    const militaryRow = root.querySelector('.resource-row[data-metric="military"]');
    const militaryText = militaryRow?.textContent ?? '';
    expect(militaryText).toContain('marines:80');
    expect(militaryText).toContain('tanks:12');
    expect(militaryText).toContain('tank-lights:30');
    expect(militaryText).toContain('medics:3');
  });

  it('shows the current Tick number', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applyTickSnapshot(state, {
      kind: 'tickSnapshot',
      snapshot: makeResourceSnapshot({ tick: 14090 }),
    });
    const tick = root.querySelector('.resource-tick-value');
    expect(tick?.textContent).toContain('14090');
  });

  it('replaces the prior value on subsequent updates (idempotent)', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applyTickSnapshot(state, {
      kind: 'tickSnapshot',
      snapshot: makeResourceSnapshot({ minerals: 100, tick: 1 }),
    });
    applyTickSnapshot(state, {
      kind: 'tickSnapshot',
      snapshot: makeResourceSnapshot({ minerals: 999, tick: 2 }),
    });
    const mineralsValue = root.querySelector(
      '.resource-row[data-metric="minerals"] .resource-value',
    );
    expect(mineralsValue?.textContent).toBe('999');
    const tick = root.querySelector('.resource-tick-value');
    expect(tick?.textContent).toContain('2');
    // Only one of each row stays in the DOM (no accumulation).
    expect(root.querySelectorAll('.resource-row[data-metric="minerals"]')).toHaveLength(1);
  });
});

describe('applySnapshot — embedded resources (snapshot-request reply)', () => {
  it('applies snap.resources to the resource panel when present', () => {
    const root = makeRoot();
    const state = initLayout(root);
    const snap: InspectorMessageSnapshot = {
      kind: 'snapshot',
      tick: 555,
      directive: null,
      perAgent: [],
      resources: makeResourceSnapshot({ tick: 555, minerals: 777 }),
    };
    applySnapshot(state, snap);
    const mineralsValue = root.querySelector(
      '.resource-row[data-metric="minerals"] .resource-value',
    );
    expect(mineralsValue?.textContent).toBe('777');
  });

  it('leaves the resource panel at its initial placeholder when snap.resources is absent', () => {
    const root = makeRoot();
    const state = initLayout(root);
    applySnapshot(state, {
      kind: 'snapshot',
      tick: 0,
      directive: null,
      perAgent: [],
    });
    const tick = root.querySelector('.resource-tick-value');
    // No snapshot applied yet → still showing the initial waiting message.
    expect(tick?.textContent).toContain('waiting');
  });
});
