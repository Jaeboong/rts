import {
  GAS_INCOME_LOW_THRESHOLD,
  WORKERS_PER_DEPOT,
  type ResourceCounts,
  type ResourceSnapshot,
} from './types';

/**
 * Phase 68-E — live AI player resource panel. Mounted as a sibling of the 3×2
 * agent grid (see render.ts initLayout). Updated every time a tickSnapshot or
 * snapshot reply lands on the BroadcastChannel.
 *
 * Sourcing: the broadcaster derives `ResourceSnapshot` from the AI player's
 * `view.myEntities` + `view.resources` + `view.income`. That's the same data
 * the LLM agents see — so the panel answers "what does the AI think it has"
 * rather than raw world state. Counts buckets that don't appear in
 * state-summary (tank-light kept separate from tank) are split here per the
 * 68-E task spec.
 */
export interface ResourcePanelHandles {
  readonly section: HTMLElement;
  readonly tickEl: HTMLElement;
  readonly mineralsValue: HTMLElement;
  readonly mineralsIncome: HTMLElement;
  readonly gasValue: HTMLElement;
  readonly gasIncome: HTMLElement;
  readonly workersValue: HTMLElement;
  readonly workersSat: HTMLElement;
  readonly buildingsValue: HTMLElement;
  readonly buildingsBreakdown: HTMLElement;
  readonly militaryValue: HTMLElement;
  readonly militaryBreakdown: HTMLElement;
}

export function buildResourcePanel(): ResourcePanelHandles {
  const section = document.createElement('section');
  section.className = 'resource-panel';
  section.dataset.role = 'ai-resources';

  const header = document.createElement('div');
  header.className = 'resource-header';
  header.textContent = 'AI PLAYER RESOURCES (live)';
  section.appendChild(header);

  const mineralsRow = makeRow('Minerals', 'minerals');
  section.appendChild(mineralsRow.row);
  const gasRow = makeRow('Gas', 'gas');
  section.appendChild(gasRow.row);

  section.appendChild(makeDivider());

  const workersRow = document.createElement('div');
  workersRow.className = 'resource-row';
  workersRow.dataset.metric = 'workers';
  const workersLabel = document.createElement('span');
  workersLabel.className = 'resource-label';
  workersLabel.textContent = 'Workers:';
  const workersValue = document.createElement('span');
  workersValue.className = 'resource-value';
  workersValue.textContent = '0';
  const workersSat = document.createElement('span');
  workersSat.className = 'resource-saturation';
  workersSat.textContent = '';
  workersRow.appendChild(workersLabel);
  workersRow.appendChild(workersValue);
  workersRow.appendChild(workersSat);
  section.appendChild(workersRow);

  const buildingsRow = document.createElement('div');
  buildingsRow.className = 'resource-row';
  buildingsRow.dataset.metric = 'buildings';
  const buildingsLabel = document.createElement('span');
  buildingsLabel.className = 'resource-label';
  buildingsLabel.textContent = 'Buildings:';
  const buildingsValue = document.createElement('span');
  buildingsValue.className = 'resource-value';
  buildingsValue.textContent = '0';
  const buildingsBreakdown = document.createElement('span');
  buildingsBreakdown.className = 'resource-breakdown';
  buildingsBreakdown.textContent = '';
  buildingsRow.appendChild(buildingsLabel);
  buildingsRow.appendChild(buildingsValue);
  buildingsRow.appendChild(buildingsBreakdown);
  section.appendChild(buildingsRow);

  const militaryRow = document.createElement('div');
  militaryRow.className = 'resource-row';
  militaryRow.dataset.metric = 'military';
  const militaryLabel = document.createElement('span');
  militaryLabel.className = 'resource-label';
  militaryLabel.textContent = 'Military:';
  const militaryValue = document.createElement('span');
  militaryValue.className = 'resource-value';
  militaryValue.textContent = '0';
  const militaryBreakdown = document.createElement('span');
  militaryBreakdown.className = 'resource-breakdown';
  militaryBreakdown.textContent = '';
  militaryRow.appendChild(militaryLabel);
  militaryRow.appendChild(militaryValue);
  militaryRow.appendChild(militaryBreakdown);
  section.appendChild(militaryRow);

  section.appendChild(makeDivider());

  const tickRow = document.createElement('div');
  tickRow.className = 'resource-tick';
  const tickEl = document.createElement('span');
  tickEl.className = 'resource-tick-value';
  tickEl.textContent = 'Tick: —  (waiting for first snapshot)';
  tickRow.appendChild(tickEl);
  section.appendChild(tickRow);

  return {
    section,
    tickEl,
    mineralsValue: mineralsRow.value,
    mineralsIncome: mineralsRow.income,
    gasValue: gasRow.value,
    gasIncome: gasRow.income,
    workersValue,
    workersSat,
    buildingsValue,
    buildingsBreakdown,
    militaryValue,
    militaryBreakdown,
  };
}

interface RowBuild {
  readonly row: HTMLElement;
  readonly value: HTMLElement;
  readonly income: HTMLElement;
}

function makeRow(label: string, key: 'minerals' | 'gas'): RowBuild {
  const row = document.createElement('div');
  row.className = 'resource-row';
  row.dataset.metric = key;
  const labelEl = document.createElement('span');
  labelEl.className = 'resource-label';
  labelEl.textContent = `${label}:`;
  const valueEl = document.createElement('span');
  valueEl.className = 'resource-value';
  valueEl.textContent = '0';
  const incomeEl = document.createElement('span');
  incomeEl.className = 'resource-income';
  incomeEl.textContent = '';
  row.appendChild(labelEl);
  row.appendChild(valueEl);
  row.appendChild(incomeEl);
  return { row, value: valueEl, income: incomeEl };
}

function makeDivider(): HTMLElement {
  const div = document.createElement('div');
  div.className = 'resource-divider';
  div.setAttribute('aria-hidden', 'true');
  return div;
}

/**
 * Apply a fresh ResourceSnapshot to the panel. Called from render.ts on both
 * `tickSnapshot` messages and `snapshot` messages that carry an embedded
 * `resources` field. Idempotent — same input produces same DOM state.
 */
export function applyResourceSnapshot(
  handles: ResourcePanelHandles,
  snap: ResourceSnapshot,
): void {
  handles.mineralsValue.textContent = formatInt(snap.minerals);
  handles.mineralsIncome.textContent = `income: ${formatPerMin(snap.mineralsPerMin)}`;
  handles.mineralsIncome.classList.remove('resource-warning');

  handles.gasValue.textContent = formatInt(snap.gas);
  const gasLow = snap.gasPerMin < GAS_INCOME_LOW_THRESHOLD;
  handles.gasIncome.textContent =
    `income: ${formatPerMin(snap.gasPerMin)}` + (gasLow ? '  ⚠️ low' : '');
  handles.gasIncome.classList.toggle('resource-warning', gasLow);

  // Workers + saturation. Three branches per spec:
  //   1) depots === 0  → critical "no depots" (precedes the OVER check; with
  //      no depots, OVER is also true but "no depots" is the more actionable
  //      message — user can't fix oversaturation without first building depots)
  //   2) workers > saturation  → critical "OVER"
  //   3) workers ≤ saturation  → "room for more"
  handles.workersValue.textContent = formatInt(snap.counts.workers);
  const depots = snap.counts.buildings.supplyDepots;
  const saturation = depots * WORKERS_PER_DEPOT;
  let satText: string;
  let critical = false;
  if (depots === 0) {
    satText = '(saturation: 0 — no depots)';
    critical = true;
  } else if (snap.counts.workers > saturation) {
    satText = `(saturation: ${saturation} — OVER)`;
    critical = true;
  } else {
    satText = `(saturation: ${saturation} — room for more)`;
  }
  handles.workersSat.textContent = satText;
  handles.workersSat.classList.toggle('resource-critical', critical);

  // Buildings. The breakdown line surfaces the per-kind totals so the user
  // can verify the LLM's "I have N barracks" claims at a glance.
  handles.buildingsValue.textContent = formatInt(snap.counts.buildings.total);
  handles.buildingsBreakdown.textContent = formatBuildingsBreakdown(snap.counts);

  // Military. tank-light split out from tank intentionally — different unit
  // kind in the engine, different role (light skirmisher vs siege).
  handles.militaryValue.textContent = formatInt(snap.counts.army.total);
  handles.militaryBreakdown.textContent = formatMilitaryBreakdown(snap.counts);

  handles.tickEl.textContent = formatTickLine(snap.tick);
}

function formatBuildingsBreakdown(counts: ResourceCounts): string {
  const b = counts.buildings;
  return (
    `CCs:${b.commandCenters} ` +
    `depots:${b.supplyDepots} ` +
    `barracks:${b.barracks} ` +
    `factories:${b.factories} ` +
    `refineries:${b.refineries}`
  );
}

function formatMilitaryBreakdown(counts: ResourceCounts): string {
  const a = counts.army;
  return (
    `marines:${a.marines} ` +
    `tanks:${a.tanks} ` +
    `tank-lights:${a.tankLights} ` +
    `medics:${a.medics}`
  );
}

function formatInt(n: number): string {
  return Math.trunc(n).toString();
}

/**
 * Format a per-minute income number with sign + integer rounding. Negative
 * income is meaningful (spend > gather) so we surface the sign explicitly.
 */
function formatPerMin(n: number): string {
  const rounded = Math.round(n);
  const sign = rounded >= 0 ? '+' : '';
  return `${sign}${rounded}/min`;
}

/**
 * "Tick: 14090" format. Caller passes the snapshot's tickAtRequest — we don't
 * compute a wall-clock "Xs ago" here because the inspector tab might be
 * paused (background tab throttling) and we'd report a misleadingly stale
 * window. The user reads the tick number directly.
 */
function formatTickLine(tick: number): string {
  return `Tick: ${tick}`;
}
