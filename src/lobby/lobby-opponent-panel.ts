import { choice, el } from './dom';
import { EFFORT_LABEL, panel, segmented, type LobbyActions, type LobbyState } from './lobby-widgets';
import {
  fastAvailable,
  selectEffort,
  selectModel,
  selectProvider,
  setAgentMode,
  setClaudeBackend,
  setFast,
  setTeam,
  CLAUDE_BACKENDS,
  type ClaudeBackend,
  type MatchConfig,
} from './match-config';
import { EFFORT_LEVELS, findModel, modelsFor, type Effort, type ModelOption, type Provider } from './model-catalog';
import { AGENT_ROLES, setRoleEffort, setRoleModel, type AgentMode, type AgentRole } from './team-config';

const PROVIDERS: readonly { id: Provider; name: string; sub: string; color: string }[] = [
  { id: 'claude', name: 'Claude', sub: 'Anthropic · Nanoclaw or API', color: '#e07b39' },
  { id: 'codex', name: 'Codex', sub: 'OpenAI · via OpenClaw', color: '#e8e4d4' },
  { id: 'scripted', name: 'Scripted', sub: 'Offline · deterministic', color: '#6a7280' },
];

const ROLE_INFO: Record<AgentRole, { readonly name: string; readonly sub: string }> = {
  commander: { name: 'Commander', sub: 'Strategy, tech and attack timing' },
  production: { name: 'Production', sub: 'Economy, builds and unit queues' },
  combat: { name: 'Combat', sub: 'Army control, every few seconds' },
};

const CLAUDE_BACKEND_LABEL: Record<ClaudeBackend, string> = { nanoclaw: 'Nanoclaw (subscription)', api: 'Anthropic API (key)' };

function claudeBackendBlock(cfg: MatchConfig, a: LobbyActions, busy: boolean): readonly HTMLElement[] {
  return [
    el('div', { className: 'lb-label' }, 'Connection'),
    segmented<ClaudeBackend>('claude-backend', CLAUDE_BACKENDS, cfg.claudeBackend, (v) => CLAUDE_BACKEND_LABEL[v],
      (v) => a.change(setClaudeBackend(cfg, v)), () => busy),
    el('div', { className: 'lb-hint' },
      cfg.claudeBackend === 'api'
        ? 'Calls the Anthropic API directly with CLAUDE_API_KEY from the config file. Billed as API usage; no WSL or Nanoclaw needed.'
        : 'Runs through Nanoclaw on your Claude subscription login (starts WSL on deploy).'),
  ];
}

const MODE_LABEL: Record<AgentMode, string> = { single: 'Single agent', team: '3-agent team' };

function modelCard(m: ModelOption, cfg: MatchConfig, a: LobbyActions, busy: boolean): HTMLElement {
  const badge = m.badge ? el('span', { className: `lb-badge${m.badge === 'flagship' ? ' is-flagship' : ''}` }, m.badge) : null;
  return choice('lb-card lb-model', cfg.modelId === m.id, `model:${m.id}`, () => a.change(selectModel(cfg, m.id)), busy,
    el('span', { className: 'lb-row' }, el('span', { className: 'lb-name' }, m.label), badge),
    el('span', { className: 'lb-id' }, m.id),
    el('span', { className: 'lb-sub' }, m.blurb + (m.supportsFast ? ' · Fast' : '')),
  );
}

function singleBlock(cfg: MatchConfig, a: LobbyActions, busy: boolean): readonly HTMLElement[] {
  const model = cfg.modelId === null ? undefined : findModel(cfg.modelId);
  const efforts = model?.efforts ?? [];
  return [
    el('div', { className: 'lb-label' }, 'Model'),
    el('div', { className: 'lb-models', attrs: { role: 'radiogroup', 'aria-label': 'Model' } }, ...modelsFor(cfg.provider).map((m) => modelCard(m, cfg, a, busy))),
    ...(efforts.length > 0
      ? [
          el('div', { className: 'lb-label' }, 'Reasoning effort'),
          segmented<Effort>('effort', EFFORT_LEVELS, cfg.effort, (v) => EFFORT_LABEL[v], (v) => a.change(selectEffort(cfg, v)), (v) => busy || !efforts.includes(v)),
          el('div', { className: 'lb-hint' }, 'Higher effort plans deeper but each decision takes longer. Medium suits real-time play.'),
        ]
      : [el('div', { className: 'lb-hint' }, 'Reasoning depth for Codex is set by the OpenClaw agent config, not per match.')]),
  ];
}

function roleRow(role: AgentRole, cfg: MatchConfig, a: LobbyActions, busy: boolean): HTMLElement {
  const setting = cfg.team[role];
  const model = findModel(setting.modelId);
  const efforts = model?.efforts ?? [];
  const models = modelsFor(cfg.provider);
  return el('div', { className: 'lb-role' },
    el('div', { className: 'lb-role-head' },
      el('span', { className: 'lb-name' }, ROLE_INFO[role].name),
      el('span', { className: 'lb-sub' }, ROLE_INFO[role].sub)),
    segmented<string>(`${role}-model`, models.map((m) => m.id), setting.modelId,
      (id) => findModel(id)?.label ?? id,
      (id) => a.change(setTeam(cfg, setRoleModel(cfg.team, cfg.provider, role, id))),
      () => busy, 'lb-seg is-compact'),
    efforts.length > 0
      ? segmented<Effort>(`${role}-effort`, EFFORT_LEVELS, setting.effort, (v) => EFFORT_LABEL[v],
          (v) => a.change(setTeam(cfg, setRoleEffort(cfg.team, role, v))),
          (v) => busy || !efforts.includes(v), 'lb-seg is-compact')
      : null,
  );
}

function teamBlock(cfg: MatchConfig, a: LobbyActions, busy: boolean): readonly HTMLElement[] {
  return [
    el('div', { className: 'lb-roles' }, ...AGENT_ROLES.map((r) => roleRow(r, cfg, a, busy))),
    el('div', { className: 'lb-hint' },
      cfg.provider === 'claude'
        ? 'Each role runs as its own Claude call. A deep Commander with a light Combat agent keeps the army responsive.'
        : 'Reasoning depth for Codex is set by the OpenClaw agent config; only the model changes per role.'),
  ];
}

function fastToggle(cfg: MatchConfig, a: LobbyActions, busy: boolean): HTMLElement {
  const ok = fastAvailable(cfg);
  const hint = ok
    ? 'Up to 2.5× faster output at premium API pricing'
    : cfg.claudeBackend === 'api'
      ? 'Opus 5.5 and Fable 5.2 only'
      : 'Needs the Anthropic API connection · Opus 5.5 and Fable 5.2 only';
  return el('button', {
    className: 'lb-card lb-toggle',
    attrs: { type: 'button', role: 'switch', 'aria-checked': cfg.fast ? 'true' : 'false', 'data-focus': 'fast', disabled: busy || !ok },
    onClick: () => a.change(setFast(cfg, !cfg.fast)),
  },
    el('span', {}, el('div', { className: 'lb-name' }, 'Fast mode'), el('div', { className: 'lb-hint' }, hint)),
    el('span', { className: 'lb-switch', attrs: { 'aria-hidden': 'true' } }),
  );
}

export function opponentPanel(s: LobbyState, a: LobbyActions, busy: boolean): HTMLElement {
  const { cfg } = s;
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
  return panel('02', 'Opposing Commander', providers,
    ...(cfg.provider === 'claude' ? claudeBackendBlock(cfg, a, busy) : []),
    el('div', { className: 'lb-label' }, 'Command structure'),
    segmented<AgentMode>('mode', ['single', 'team'], cfg.agentMode, (v) => MODE_LABEL[v], (v) => a.change(setAgentMode(cfg, v)), () => busy),
    ...(cfg.agentMode === 'team' ? teamBlock(cfg, a, busy) : singleBlock(cfg, a, busy)),
    fastToggle(cfg, a, busy),
  );
}
