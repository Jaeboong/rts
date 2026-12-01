import { choice, el } from './dom';
import { DEFAULT_MAP_LABEL, mapPanel } from './lobby-map-panel';
import { opponentPanel } from './lobby-opponent-panel';
import { panel, segmented, type LobbyActions, type LobbyState } from './lobby-widgets';
import {
  AI_INTERVAL_CHOICES_MS,
  DEFAULT_MAP,
  describeOpponent,
  STARTING_RESOURCES,
  type Faction,
  type GameSpeed,
  type StartingResources,
} from './match-config';

const FACTIONS: readonly { id: Faction; name: string; emblem: string; sub: string }[] = [
  { id: 'allies', name: 'Allies', emblem: '★', sub: 'Olive drab' },
  { id: 'axis', name: 'Axis', emblem: '✠', sub: 'Field grey' },
];
const RESOURCE_LABEL: Record<StartingResources, string> = { low: 'Low', standard: 'Standard', high: 'High' };
const SPEEDS: readonly GameSpeed[] = [1, 2, 4];

function commandPanel(s: LobbyState, a: LobbyActions, busy: boolean): HTMLElement {
  const { cfg } = s;
  const llm = cfg.provider !== 'scripted';
  return panel('03', 'Your Command',
    el('div', { className: 'lb-label' }, 'Faction'),
    el('div', { className: 'lb-factions', attrs: { role: 'radiogroup', 'aria-label': 'Faction' } },
      ...FACTIONS.map((f) =>
        choice('lb-card lb-faction', cfg.faction === f.id, `faction:${f.id}`, () => a.change({ ...cfg, faction: f.id }), busy,
          el('div', { className: 'lb-emblem', attrs: { 'aria-hidden': 'true' } }, f.emblem),
          el('div', { className: 'lb-name' }, f.name),
          el('div', { className: 'lb-sub' }, f.sub),
        ),
      ),
    ),
    el('div', { className: 'lb-label' }, 'Starting resources'),
    segmented<StartingResources>('resources', ['low', 'standard', 'high'], cfg.startingResources,
      (v) => RESOURCE_LABEL[v], (v) => a.change({ ...cfg, startingResources: v }), () => busy),
    el('div', { className: 'lb-hint' }, `${STARTING_RESOURCES[cfg.startingResources].minerals} minerals · ${STARTING_RESOURCES[cfg.startingResources].gas} gas, both sides`),
    el('div', { className: 'lb-label' }, 'Game speed'),
    segmented<GameSpeed>('speed', SPEEDS, cfg.gameSpeed, (v) => `${v}×`, (v) => a.change({ ...cfg, gameSpeed: v }), () => busy),
    llm ? el('div', { className: 'lb-label' }, 'AI decision interval') : null,
    llm ? segmented('interval', AI_INTERVAL_CHOICES_MS, cfg.aiIntervalMs, (v) => `${v / 1000}s`, (v) => a.change({ ...cfg, aiIntervalMs: v }), () => busy) : null,
  );
}

function footer(s: LobbyState, a: LobbyActions, busy: boolean): HTMLElement {
  const { cfg, phase } = s;
  const mapName = cfg.mapKey === DEFAULT_MAP ? DEFAULT_MAP_LABEL : cfg.mapKey;
  const factionName = FACTIONS.find((f) => f.id === cfg.faction)?.name ?? '';
  const statusClass = phase.kind === 'busy' ? ' is-busy' : phase.kind === 'error' ? ' is-error' : '';
  const statusText = phase.kind === 'idle' ? 'Enter deploys · settings are remembered' : phase.text;
  return el('footer', { className: 'lb-footer' },
    el('button', { className: 'lb-btn is-ghost', attrs: { type: 'button', disabled: busy }, onClick: () => a.reset() }, 'Reset'),
    el('div', { className: 'lb-brief' },
      el('div', {}, el('b', {}, factionName), ' on ', el('b', {}, mapName), ' vs ', el('b', {}, describeOpponent(cfg)), ` · ${cfg.gameSpeed}×`),
      el('div', { className: `lb-status${statusClass}`, attrs: { role: 'status', 'aria-live': 'polite' } }, statusText),
    ),
    el('button', { className: 'lb-btn', attrs: { type: 'button', disabled: busy, 'data-focus': 'deploy' }, onClick: () => a.deploy() },
      busy ? el('span', { className: 'lb-spinner', attrs: { 'aria-hidden': 'true' } }) : null,
      busy ? 'Deploying' : 'Deploy ▸'),
  );
}

export function renderLobby(root: HTMLElement, s: LobbyState, a: LobbyActions): void {
  const focused = document.activeElement instanceof HTMLElement && root.contains(document.activeElement)
    ? document.activeElement.getAttribute('data-focus')
    : null;
  const busy = s.phase.kind === 'busy';
  const shell = el('div', { className: 'lb-shell' },
    el('header', { className: 'lb-header' },
      el('div', {}, el('div', { className: 'lb-eyebrow' }, 'Operation Briefing · Skirmish'),
        el('h1', { className: 'lb-title' }, 'Prepare for ', el('span', {}, 'Battle'))),
      el('div', { className: 'lb-meta' }, 'LLM backends start on deploy', el('br'), 'cold start can take 30–90s'),
    ),
    el('div', { className: 'lb-main' }, mapPanel(s, a, busy), opponentPanel(s, a, busy), commandPanel(s, a, busy)),
    footer(s, a, busy),
  );
  root.replaceChildren(shell);
  if (focused !== null) {
    const again = root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`);
    again?.focus();
  }
}
