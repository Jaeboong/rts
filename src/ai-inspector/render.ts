import type { LLMExchange } from '../game/players/types';

import { renderCommandsInto, tryParseCommands } from './commands-render';
import { renderDirectiveInto } from './directive-render';
import {
  applyResourceSnapshot,
  buildResourcePanel,
  type ResourcePanelHandles,
} from './resource-render';
import {
  AGENT_NAMES,
  type AgentName,
  type InspectorMessageDirective,
  type InspectorMessageExchange,
  type InspectorMessageInflight,
  type InspectorMessageSnapshot,
  type InspectorMessageTickSnapshot,
} from './types';

interface AgentPanelHandles {
  readonly exchangesBody: HTMLElement;
  readonly directiveBody: HTMLElement;
  readonly inflightDot: HTMLElement;
  exchangeMap: Map<number, HTMLElement>;
  commandMap: Map<number, HTMLElement>;
}

export interface InspectorState {
  readonly root: HTMLElement;
  readonly panels: Map<AgentName, AgentPanelHandles>;
  readonly footer: HTMLElement;
  readonly resourcePanel: ResourcePanelHandles;
}

const ROLE_BY_AGENT: Readonly<Record<AgentName, string>> = {
  commander: 'strategy / directive',
  production: 'workers · build · produce',
  combat: 'army · attack · defend',
};

const EFFORT_BY_AGENT: Readonly<Record<AgentName, 'low' | 'medium' | 'high'>> = {
  commander: 'high',
  production: 'medium',
  combat: 'medium',
};

const TOP_PANEL_LABEL = 'recent exchanges';
const BOTTOM_PANEL_LABEL = 'directive / decisions';

const RING_DISPLAY_CAP = 50;

/**
 * Builds the layout:
 *   - Top: AI player resource panel (Phase 68-E, full-width)
 *   - Below: 3-column × 2-row agent grid wrapped in `.agent-grid`
 *     - Row 1 (top): commander / production / combat exchange feeds
 *     - Row 2 (bottom): commander directive / production decisions / combat decisions
 *
 * For Phase 64-E only the directive bottom panel is fed live data; production/
 * combat bottom panels are placeholder slots reserved for a future phase.
 *
 * Layout note (68-E): the resource panel sits as a sibling of `.agent-grid`,
 * NOT as a 7th cell of the 3×2 CSS grid — the existing exchange/directive
 * code is hard-wired around the 6-cell grid and we don't want to invalidate
 * its tests. `#ai-inspector-root` is now flex/auto; `.agent-grid` carries the
 * 3×2 grid CSS.
 */
export function initLayout(root: HTMLElement): InspectorState {
  root.innerHTML = '';

  // Top: full-width resource panel.
  const resourcePanel = buildResourcePanel();
  root.appendChild(resourcePanel.section);

  // Below: the existing 3×2 agent grid, wrapped so its CSS stays self-contained.
  const grid = document.createElement('div');
  grid.className = 'agent-grid';
  root.appendChild(grid);

  const exchangePanels = new Map<AgentName, ReturnType<typeof makeExchangePanel>>();
  const directivePanels = new Map<AgentName, HTMLElement>();

  for (const name of AGENT_NAMES) {
    const built = makeExchangePanel(name);
    grid.appendChild(built.panel);
    exchangePanels.set(name, built);
  }
  for (const name of AGENT_NAMES) {
    const built = makeDirectivePanel(name);
    grid.appendChild(built.panel);
    directivePanels.set(name, built.body);
  }

  const panels = new Map<AgentName, AgentPanelHandles>();
  for (const name of AGENT_NAMES) {
    const ex = exchangePanels.get(name);
    const dirBody = directivePanels.get(name);
    if (ex === undefined || dirBody === undefined) continue;
    panels.set(name, {
      exchangesBody: ex.body,
      directiveBody: dirBody,
      inflightDot: ex.dot,
      exchangeMap: new Map(),
      commandMap: new Map(),
    });
  }

  const footer = document.createElement('div');
  footer.className = 'connection-bar';
  footer.dataset.connected = 'false';
  footer.textContent = 'channel: rts2-ai-inspector · disconnected';
  root.parentElement?.appendChild(footer);

  return { root, panels, footer, resourcePanel };
}

interface ExchangePanelBuild {
  readonly panel: HTMLElement;
  readonly body: HTMLElement;
  readonly dot: HTMLElement;
}

function makeExchangePanel(agent: AgentName): ExchangePanelBuild {
  const panel = makePanelShell(agent, 'top');
  const body = panel.body;
  body.dataset.role = 'exchanges';
  appendEmptyExchanges(body);
  return { panel: panel.section, body, dot: panel.dot };
}

interface DirectivePanelBuild {
  readonly panel: HTMLElement;
  readonly body: HTMLElement;
}

function makeDirectivePanel(agent: AgentName): DirectivePanelBuild {
  const panel = makePanelShell(agent, 'bottom');
  const body = panel.body;
  body.dataset.role = agent === 'commander' ? 'directive' : 'decisions';
  appendEmptyDirective(body, agent);
  return { panel: panel.section, body };
}

interface PanelShell {
  readonly section: HTMLElement;
  readonly body: HTMLElement;
  readonly dot: HTMLElement;
}

function makePanelShell(agent: AgentName, row: 'top' | 'bottom'): PanelShell {
  const section = document.createElement('section');
  section.className = 'panel';
  section.dataset.agent = agent;
  section.dataset.row = row;

  const header = document.createElement('div');
  header.className = 'panel-header';

  const nameEl = document.createElement('span');
  nameEl.className = 'agent-name';
  nameEl.textContent = agent;
  header.appendChild(nameEl);

  const roleEl = document.createElement('span');
  roleEl.className = 'role';
  roleEl.textContent =
    row === 'top' ? TOP_PANEL_LABEL : agent === 'commander' ? BOTTOM_PANEL_LABEL : ROLE_BY_AGENT[agent];
  header.appendChild(roleEl);

  const badge = document.createElement('span');
  badge.className = 'badge';
  const effortEl = document.createElement('span');
  effortEl.className = 'effort';
  effortEl.dataset.effort = EFFORT_BY_AGENT[agent];
  effortEl.textContent = EFFORT_BY_AGENT[agent];
  badge.appendChild(effortEl);
  const dot = document.createElement('span');
  dot.className = 'inflight-dot';
  dot.dataset.inflight = 'false';
  dot.title = 'in-flight indicator';
  badge.appendChild(dot);
  header.appendChild(badge);

  section.appendChild(header);

  const body = document.createElement('div');
  body.className = 'panel-body';
  section.appendChild(body);

  return { section, body, dot };
}

function appendEmptyExchanges(body: HTMLElement): void {
  body.innerHTML = '';
  const empty = document.createElement('div');
  empty.className = 'exchange-empty';
  empty.textContent = 'no exchanges yet — waiting for agent activity';
  body.appendChild(empty);
}

function appendEmptyDirective(body: HTMLElement, agent: AgentName): void {
  body.innerHTML = '';
  const empty = document.createElement('div');
  empty.className = 'directive-empty';
  empty.textContent =
    agent === 'commander'
      ? 'no directive parsed yet'
      : 'decision feed reserved (future phase)';
  body.appendChild(empty);
}

export function applySnapshot(
  state: InspectorState,
  snap: InspectorMessageSnapshot,
): void {
  for (const perAgent of snap.perAgent) {
    const handle = state.panels.get(perAgent.agent);
    if (handle === undefined) continue;
    handle.exchangesBody.innerHTML = '';
    handle.exchangeMap = new Map();
    if (perAgent.recentExchanges.length === 0) {
      appendEmptyExchanges(handle.exchangesBody);
    } else {
      // newest first; iterate oldest → newest and prepend so newest stays at top
      for (let i = perAgent.recentExchanges.length - 1; i >= 0; i--) {
        renderExchangeInto(handle, perAgent.recentExchanges[i]);
      }
    }
    handle.inflightDot.dataset.inflight = perAgent.inFlight ? 'true' : 'false';

    // Bottom panel for production/combat — populate command history from
    // exchanges' rawResponse. Snapshot doesn't carry per-command apply results,
    // so they render without ok/reject markers (live applyExchange messages do
    // include them).
    if (perAgent.agent !== 'commander') {
      handle.directiveBody.innerHTML = '';
      handle.commandMap = new Map();
      let any = false;
      for (let i = perAgent.recentExchanges.length - 1; i >= 0; i--) {
        const ex = perAgent.recentExchanges[i];
        const cmds = tryParseCommands(ex.rawResponse);
        if (cmds !== undefined && cmds.length > 0) {
          renderCommandsInto(handle, ex, cmds, undefined);
          any = true;
        }
      }
      if (!any) appendEmptyDirective(handle.directiveBody, perAgent.agent);
    }
  }
  const commander = state.panels.get('commander');
  if (commander !== undefined) {
    if (snap.directive !== null) renderDirectiveInto(commander.directiveBody, snap.directive);
    else appendEmptyDirective(commander.directiveBody, 'commander');
  }

  // Phase 68-E: snapshot reply may carry the latest ResourceSnapshot so a
  // freshly-opened inspector tab populates the live panel without waiting up
  // to TICK_SNAPSHOT_INTERVAL_TICKS for the next periodic broadcast. Optional
  // because legacy fixtures construct snapshots without resources.
  if (snap.resources !== undefined) {
    applyResourceSnapshot(state.resourcePanel, snap.resources);
  }
}

export function applyTickSnapshot(
  state: InspectorState,
  msg: InspectorMessageTickSnapshot,
): void {
  applyResourceSnapshot(state.resourcePanel, msg.snapshot);
}

export function applyExchange(
  state: InspectorState,
  msg: InspectorMessageExchange,
): void {
  const handle = state.panels.get(msg.agent);
  if (handle === undefined) return;
  const placeholder = handle.exchangesBody.querySelector('.exchange-empty');
  if (placeholder !== null) placeholder.remove();
  renderExchangeInto(handle, msg.exchange);

  if (msg.agent !== 'commander') {
    const cmds = msg.commands ?? tryParseCommands(msg.exchange.rawResponse);
    if (cmds !== undefined && cmds.length > 0) {
      const emptyDir = handle.directiveBody.querySelector('.directive-empty');
      if (emptyDir !== null) emptyDir.remove();
      renderCommandsInto(handle, msg.exchange, cmds, msg.commandResults);
    }
  }
}

export function applyDirective(
  state: InspectorState,
  msg: InspectorMessageDirective,
): void {
  const commander = state.panels.get('commander');
  if (commander === undefined) return;
  renderDirectiveInto(commander.directiveBody, msg.directive);
}

export function applyInflight(
  state: InspectorState,
  msg: InspectorMessageInflight,
): void {
  const handle = state.panels.get(msg.agent);
  if (handle === undefined) return;
  handle.inflightDot.dataset.inflight = msg.inFlight ? 'true' : 'false';
}

export function setConnected(state: InspectorState, connected: boolean): void {
  state.footer.dataset.connected = connected ? 'true' : 'false';
  state.footer.textContent = connected
    ? 'channel: rts2-ai-inspector · connected'
    : 'channel: rts2-ai-inspector · disconnected';
}

function renderExchangeInto(
  handle: AgentPanelHandles,
  ex: LLMExchange,
): void {
  const existing = handle.exchangeMap.get(ex.tickAtRequest);
  const node = buildExchangeNode(ex);
  if (existing !== undefined) {
    existing.replaceWith(node);
  } else {
    handle.exchangesBody.insertBefore(node, handle.exchangesBody.firstChild);
  }
  handle.exchangeMap.set(ex.tickAtRequest, node);
  while (handle.exchangesBody.children.length > RING_DISPLAY_CAP) {
    const last = handle.exchangesBody.lastElementChild;
    if (last === null) break;
    const tickAttr = last.getAttribute('data-tick');
    if (tickAttr !== null) {
      const tick = Number(tickAttr);
      if (Number.isFinite(tick)) handle.exchangeMap.delete(tick);
    }
    last.remove();
  }
}

function buildExchangeNode(ex: LLMExchange): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'exchange';
  wrap.dataset.status = ex.status;
  wrap.dataset.tick = String(ex.tickAtRequest);

  const meta = document.createElement('div');
  meta.className = 'exchange-meta';
  const tick = document.createElement('span');
  tick.textContent = `tick ${ex.tickAtRequest}`;
  meta.appendChild(tick);
  const status = document.createElement('span');
  status.className = 'status';
  status.dataset.status = ex.status;
  status.textContent = ex.status;
  meta.appendChild(status);
  const parsed = document.createElement('span');
  parsed.textContent = `parsed ${ex.parsedCount}`;
  meta.appendChild(parsed);
  if (ex.respondedAtMs !== null) {
    const lat = Math.max(0, Math.round(ex.respondedAtMs - ex.requestedAtMs));
    const latEl = document.createElement('span');
    latEl.textContent = `${lat}ms`;
    meta.appendChild(latEl);
  }
  if (ex.error !== undefined && ex.error.length > 0) {
    const err = document.createElement('span');
    err.style.color = '#ff4136';
    err.textContent = `err: ${ex.error}`;
    meta.appendChild(err);
  }
  wrap.appendChild(meta);

  const text = document.createElement('div');
  text.className = 'exchange-text';
  text.textContent = pickPreviewText(ex);
  wrap.appendChild(text);

  const toggle = document.createElement('button');
  toggle.className = 'exchange-toggle';
  toggle.type = 'button';
  toggle.textContent = 'expand';
  toggle.addEventListener('click', () => {
    const expanded = text.classList.toggle('expanded');
    if (expanded) {
      text.textContent = `prompt:\n${ex.prompt}\n\nresponse:\n${ex.rawResponse ?? '(none)'}`;
      toggle.textContent = 'collapse';
    } else {
      text.textContent = pickPreviewText(ex);
      toggle.textContent = 'expand';
    }
  });
  wrap.appendChild(toggle);

  return wrap;
}

function pickPreviewText(ex: LLMExchange): string {
  if (ex.rawResponse !== null && ex.rawResponse.length > 0) return ex.rawResponse;
  return ex.prompt;
}

