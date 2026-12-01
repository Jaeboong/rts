import { choice, el } from './dom';
import {
  AI_INTERVAL_CHOICES_MS,
  DEFAULT_MAP,
  describeOpponent,
  selectEffort,
  selectModel,
  selectProvider,
  setFast,
  STARTING_RESOURCES,
  type Faction,
  type GameSpeed,
  type MatchConfig,
  type StartingResources,
} from './match-config';
import { EFFORT_LEVELS, findModel, modelsFor, type Effort, type ModelOption, type Provider } from './model-catalog';

export type LobbyPhase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'busy'; readonly text: string }
  | { readonly kind: 'error'; readonly text: string };

export interface LobbyState {
  readonly cfg: MatchConfig;
  readonly maps: readonly string[];
  readonly phase: LobbyPhase;
}

export interface LobbyActions {
  readonly change: (cfg: MatchConfig) => void;
  readonly deploy: () => void;
  readonly reset: () => void;
}

const PROVIDERS: readonly { id: Provider; name: string; sub: string; color: string }[] = [
  { id: 'claude', name: 'Claude', sub: 'Anthropic · via Nanoclaw', color: '#e07b39' },
  { id: 'codex', name: 'Codex', sub: 'OpenAI · via OpenClaw', color: '#e8e4d4' },
  { id: 'scripted', name: 'Scripted', sub: 'Offline · deterministic', color: '#6a7280' },
];

const EFFORT_LABEL: Record<Effort, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-High', max: 'Max' };
const FACTIONS: readonly { id: Faction; name: string; emblem: string; sub: string }[] = [
  { id: 'allies', name: 'Allies', emblem: '★', sub: 'Olive drab' },
  { id: 'axis', name: 'Axis', emblem: '✠', sub: 'Field grey' },
];
const RESOURCE_LABEL: Record<StartingResources, string> = { low: 'Low', standard: 'Standard', high: 'High' };
const SPEEDS: readonly GameSpeed[] = [1, 2, 4];

function segmented<T extends string | number>(
  name: string,
  options: readonly T[],
  current: T | null,
  label: (v: T) => string,
  onPick: (v: T) => void,
  isDisabled: (v: T) => boolean = () => false,
): HTMLElement {
  return el(
    'div',
    { className: 'lb-seg', attrs: { role: 'radiogroup', 'aria-label': name } },
    ...options.map((v) =>
      el(
        'button',
        {
          attrs: {
            type: 'button',
            role: 'radio',
            'aria-checked': v === current ? 'true' : 'false',
            'data-focus': `${name}:${v}`,
            disabled: isDisabled(v),
          },
          onClick: () => onPick(v),
        },
        label(v),
      ),
    ),
  );
}

function panel(index: string, title: string, ...children: readonly (HTMLElement | null)[]): HTMLElement {
  return el('section', { className: 'lb-panel' }, el('h2', { className: 'lb-h2' }, el('i', {}, index), title), ...children);
}

function mapPanel(s: LobbyState, a: LobbyActions, busy: boolean): HTMLElement {
  const entries = [{ key: DEFAULT_MAP, name: 'Expansion Front', sub: 'Default preset · 2 players' }, ...s.maps.map((m) => ({ key: m, name: m, sub: 'Saved map' }))];
  return panel(
    '01',
    'Theater',
    el(
      'div',
      { className: 'lb-maps', attrs: { role: 'radiogroup', 'aria-label': 'Map' } },
      ...entries.map((m) =>
        choice('lb-card lb-map', s.cfg.mapKey === m.key, `map:${m.key}`, () => a.change({ ...s.cfg, mapKey: m.key }), busy,
          el('span', { className: 'lb-thumb', attrs: { 'aria-hidden': 'true' } }),
          el('span', {}, el('div', { className: 'lb-name' }, m.name), el('div', { className: 'lb-sub' }, m.sub)),
        ),
      ),
    ),
  );
}

function modelCard(m: ModelOption, s: LobbyState, a: LobbyActions, busy: boolean): HTMLElement {
  const badge = m.badge ? el('span', { className: `lb-badge${m.badge === 'flagship' ? ' is-flagship' : ''}` }, m.badge) : null;
  return choice('lb-card lb-model', s.cfg.modelId === m.id, `model:${m.id}`, () => a.change(selectModel(s.cfg, m.id)), busy,
    el('span', { className: 'lb-row' }, el('span', { className: 'lb-name' }, m.label), badge),
    el('span', { className: 'lb-id' }, m.id),
    el('span', { className: 'lb-sub' }, m.blurb + (m.supportsFast ? ' · Fast' : '')),
  );
}

function opponentPanel(s: LobbyState, a: LobbyActions, busy: boolean): HTMLElement {
  const { cfg } = s;
  const model = cfg.modelId === null ? undefined : findModel(cfg.modelId);
  const providers = el('div', { className: 'lb-providers', attrs: { role: 'radiogroup', 'aria-label': 'Provider' } },
    ...PROVIDERS.map((p) =>
      choice('lb-card lb-provider', cfg.provider === p.id, `provider:${p.id}`, () => a.change(selectProvider(cfg, p.id)), busy,
        el('div', { className: 'lb-name' }, el('span', { className: 'lb-dot', attrs: { style: `background:${p.color}` } }), p.name),
        el('div', { className: 'lb-sub' }, p.sub),
      ),
    ),
  );
  if (cfg.provider === 'scripted') {
    return panel('02', 'Opposing Commander', providers,
      el('div', { className: 'lb-hint' }, 'Rule-based build orders and attack waves. Runs fully offline with no model calls, so it starts instantly.'));
  }
  const efforts = model?.efforts ?? [];
  const effortBlock = efforts.length > 0
    ? [
        el('div', { className: 'lb-label' }, 'Reasoning effort'),
        segmented<Effort>('effort', EFFORT_LEVELS, cfg.effort, (v) => EFFORT_LABEL[v], (v) => a.change(selectEffort(cfg, v)), (v) => busy || !efforts.includes(v)),
        el('div', { className: 'lb-hint' }, 'Higher effort plans deeper but each decision takes longer. Medium suits real-time play.'),
      ]
    : [el('div', { className: 'lb-hint' }, 'Reasoning depth for Codex is set by the OpenClaw agent config, not per match.')];
  const fastOk = model?.supportsFast === true;
  const fast = el('button', {
    className: 'lb-card lb-toggle',
    attrs: { type: 'button', role: 'switch', 'aria-checked': cfg.fast ? 'true' : 'false', 'data-focus': 'fast', disabled: busy || !fastOk },
    onClick: () => a.change(setFast(cfg, !cfg.fast)),
  },
    el('span', {}, el('div', { className: 'lb-name' }, 'Fast mode'),
      el('div', { className: 'lb-hint' }, fastOk ? 'Up to 2.5× faster output · API credits only, not on subscription login' : 'Opus 5.5 and Fable 5.2 only · API credits only')),
    el('span', { className: 'lb-switch', attrs: { 'aria-hidden': 'true' } }),
  );
  return panel('02', 'Opposing Commander', providers,
    el('div', { className: 'lb-label' }, 'Model'),
    el('div', { className: 'lb-models', attrs: { role: 'radiogroup', 'aria-label': 'Model' } }, ...modelsFor(cfg.provider).map((m) => modelCard(m, s, a, busy))),
    ...effortBlock,
    fast,
  );
}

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
  const mapName = cfg.mapKey === DEFAULT_MAP ? 'Expansion Front' : cfg.mapKey;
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
