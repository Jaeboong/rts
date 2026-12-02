import {
  defaultModelFor,
  EFFORT_LEVELS,
  findModel,
  type Effort,
  type ModelOption,
  type Provider,
} from './model-catalog';
import type { LlmCallOptions } from '../game/players/llm-options';

import { AGENT_ROLES, defaultTeamFor, normalizeTeam, type AgentMode, type AgentRole, type TeamConfig } from './team-config';

export type Faction = 'allies' | 'axis';
export type StartingResources = 'low' | 'standard' | 'high';
export type GameSpeed = 1 | 2 | 4;

export const AI_INTERVAL_CHOICES_MS = [3000, 5000, 8000, 12000] as const;
export type AiIntervalMs = (typeof AI_INTERVAL_CHOICES_MS)[number];

export const DEFAULT_MAP = '_default_';

// How Claude is reached: the Nanoclaw bridge (subscription login, WSL) or the
// Anthropic API directly with the app's CLAUDE_API_KEY.
export const CLAUDE_BACKENDS = ['nanoclaw', 'api'] as const;
export type ClaudeBackend = (typeof CLAUDE_BACKENDS)[number];

export interface MatchConfig {
  readonly mapKey: string;
  readonly provider: Provider;
  readonly claudeBackend: ClaudeBackend;
  readonly modelId: string | null;
  readonly effort: Effort | null;
  readonly fast: boolean;
  readonly faction: Faction;
  readonly startingResources: StartingResources;
  readonly gameSpeed: GameSpeed;
  readonly aiIntervalMs: AiIntervalMs;
  readonly agentMode: AgentMode;
  readonly team: TeamConfig;
}

export const STARTING_RESOURCES: Record<StartingResources, { readonly minerals: number; readonly gas: number }> = {
  low: { minerals: 200, gas: 0 },
  standard: { minerals: 400, gas: 200 },
  high: { minerals: 1000, gas: 500 },
};

export const DEFAULT_MATCH_CONFIG: MatchConfig = {
  mapKey: DEFAULT_MAP,
  provider: 'claude',
  claudeBackend: 'nanoclaw',
  modelId: 'claude-opus-5-5',
  effort: 'medium',
  fast: false,
  faction: 'allies',
  startingResources: 'standard',
  gameSpeed: 1,
  aiIntervalMs: 5000,
  agentMode: 'single',
  team: defaultTeamFor('claude'),
};

function modelDefaults(model: ModelOption | undefined): Pick<MatchConfig, 'modelId' | 'effort' | 'fast'> {
  if (!model) return { modelId: null, effort: null, fast: false };
  return { modelId: model.id, effort: model.defaultEffort, fast: false };
}

export function selectProvider(cfg: MatchConfig, provider: Provider): MatchConfig {
  if (cfg.provider === provider) return cfg;
  return {
    ...cfg,
    provider,
    ...modelDefaults(defaultModelFor(provider)),
    agentMode: provider === 'scripted' ? 'single' : cfg.agentMode,
    team: defaultTeamFor(provider),
  };
}

export function selectModel(cfg: MatchConfig, modelId: string): MatchConfig {
  const model = findModel(modelId);
  if (!model || model.provider !== cfg.provider) return cfg;
  const effort = cfg.effort !== null && model.efforts.includes(cfg.effort) ? cfg.effort : model.defaultEffort;
  return { ...cfg, modelId: model.id, effort, fast: cfg.fast && model.supportsFast };
}

export function selectEffort(cfg: MatchConfig, effort: Effort): MatchConfig {
  const model = cfg.modelId === null ? undefined : findModel(cfg.modelId);
  if (!model || !model.efforts.includes(effort)) return cfg;
  return { ...cfg, effort };
}

// Fast mode is billed as API credits only, so on the subscription (Nanoclaw)
// path it is never offered.
export function fastAvailable(cfg: MatchConfig): boolean {
  if (cfg.provider !== 'claude' || cfg.claudeBackend !== 'api') return false;
  if (cfg.agentMode === 'team') return AGENT_ROLES.some((r) => findModel(cfg.team[r].modelId)?.supportsFast === true);
  return cfg.modelId !== null && findModel(cfg.modelId)?.supportsFast === true;
}

export function setFast(cfg: MatchConfig, fast: boolean): MatchConfig {
  if (fast && !fastAvailable(cfg)) return cfg;
  return { ...cfg, fast };
}

export function setClaudeBackend(cfg: MatchConfig, claudeBackend: ClaudeBackend): MatchConfig {
  const next = { ...cfg, claudeBackend };
  return { ...next, fast: next.fast && fastAvailable(next) };
}

export function setAgentMode(cfg: MatchConfig, agentMode: AgentMode): MatchConfig {
  if (cfg.provider === 'scripted' && agentMode === 'team') return cfg;
  const next = { ...cfg, agentMode };
  return { ...next, fast: next.fast && fastAvailable(next) };
}

export function setTeam(cfg: MatchConfig, team: TeamConfig): MatchConfig {
  const next = { ...cfg, team };
  return { ...next, fast: next.fast && fastAvailable(next) };
}

function pick<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  const hit = allowed.find((a) => a === value);
  return hit === undefined ? fallback : hit;
}

// Rebuilds a valid config from untrusted input (localStorage), so a stale
// saved model id from an older build can never reach the backend.
export function normalizeMatchConfig(raw: unknown, mapKeys: readonly string[] = []): MatchConfig {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_MATCH_CONFIG;
  const r: Record<string, unknown> = { ...raw };
  const d = DEFAULT_MATCH_CONFIG;
  const provider = pick<Provider>(r.provider, ['claude', 'codex', 'scripted'], d.provider);
  let cfg: MatchConfig = {
    ...d,
    ...modelDefaults(defaultModelFor(provider)),
    provider,
    claudeBackend: pick<ClaudeBackend>(r.claudeBackend, CLAUDE_BACKENDS, d.claudeBackend),
    mapKey: typeof r.mapKey === 'string' && (r.mapKey === DEFAULT_MAP || mapKeys.includes(r.mapKey)) ? r.mapKey : DEFAULT_MAP,
    faction: pick<Faction>(r.faction, ['allies', 'axis'], d.faction),
    startingResources: pick<StartingResources>(r.startingResources, ['low', 'standard', 'high'], d.startingResources),
    gameSpeed: pick<GameSpeed>(r.gameSpeed, [1, 2, 4], d.gameSpeed),
    aiIntervalMs: pick<AiIntervalMs>(r.aiIntervalMs, AI_INTERVAL_CHOICES_MS, d.aiIntervalMs),
    agentMode: provider === 'scripted' ? 'single' : pick<AgentMode>(r.agentMode, ['single', 'team'], d.agentMode),
    team: normalizeTeam(r.team, provider),
  };
  if (typeof r.modelId === 'string') cfg = selectModel(cfg, r.modelId);
  const effort = pick<Effort | null>(r.effort, EFFORT_LEVELS, null);
  if (effort !== null) cfg = selectEffort(cfg, effort);
  if (r.fast === true) cfg = setFast(cfg, true);
  return cfg;
}

export function toLlmCallOptions(cfg: MatchConfig): LlmCallOptions {
  if (cfg.provider === 'scripted' || cfg.modelId === null) return {};
  return {
    model: cfg.modelId,
    ...(cfg.effort !== null ? { effort: cfg.effort } : {}),
    ...(cfg.fast ? { fast: true } : {}),
  };
}

export function toRoleCallOptions(cfg: MatchConfig): Readonly<Record<AgentRole, LlmCallOptions>> {
  const out: Partial<Record<AgentRole, LlmCallOptions>> = {};
  for (const role of AGENT_ROLES) {
    const r = cfg.team[role];
    const model = findModel(r.modelId);
    out[role] = {
      model: r.modelId,
      ...(r.effort !== null ? { effort: r.effort } : {}),
      ...(cfg.fast && model?.supportsFast ? { fast: true } : {}),
    };
  }
  return { commander: out.commander ?? {}, production: out.production ?? {}, combat: out.combat ?? {} };
}

function apiTag(cfg: MatchConfig): string {
  return cfg.provider === 'claude' && cfg.claudeBackend === 'api' ? ' (API)' : '';
}

const ROLE_SHORT: Record<AgentRole, string> = { commander: 'Cmd', production: 'Prod', combat: 'Cbt' };

function shortModel(id: string): string {
  return findModel(id)?.label ?? id;
}

export function describeOpponent(cfg: MatchConfig): string {
  if (cfg.provider === 'scripted') return 'Scripted AI';
  if (cfg.agentMode === 'team') {
    const name = cfg.provider === 'claude' ? `Claude team${apiTag(cfg)}` : 'Codex team';
    const roles = AGENT_ROLES.map((role) => {
      const r = cfg.team[role];
      return `${ROLE_SHORT[role]} ${shortModel(r.modelId)}${r.effort ? `/${r.effort}` : ''}`;
    });
    return [name, ...roles].join(' · ');
  }
  const model = cfg.modelId === null ? undefined : findModel(cfg.modelId);
  const name = `${cfg.provider === 'claude' ? 'Claude' : 'Codex'} ${model?.label ?? 'default'}${apiTag(cfg)}`;
  const parts = [name];
  if (cfg.effort !== null) parts.push(`effort ${cfg.effort}`);
  if (cfg.fast) parts.push('fast');
  return parts.join(' · ');
}
