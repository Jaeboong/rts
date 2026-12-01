import { EFFORT_LEVELS, findModel, type Effort, type Provider } from './model-catalog';

export const AGENT_ROLES = ['commander', 'production', 'combat'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];
export type AgentMode = 'single' | 'team';

export interface RoleSetting {
  readonly modelId: string;
  readonly effort: Effort | null;
}

export type TeamConfig = Readonly<Record<AgentRole, RoleSetting>>;

// Commander plans slowly and deeply; Combat must react fast, so it gets the
// lightest model by default. Production sits in between.
const CLAUDE_TEAM: TeamConfig = {
  commander: { modelId: 'claude-opus-5-5', effort: 'high' },
  production: { modelId: 'claude-sonnet-5-5', effort: 'medium' },
  combat: { modelId: 'claude-haiku-5-5', effort: 'low' },
};

const CODEX_TEAM: TeamConfig = {
  commander: { modelId: 'openai-codex/gpt-5.5', effort: null },
  production: { modelId: 'openai-codex/gpt-5.5', effort: null },
  combat: { modelId: 'openai-codex/gpt-5.4', effort: null },
};

export function defaultTeamFor(provider: Provider): TeamConfig {
  return provider === 'codex' ? CODEX_TEAM : CLAUDE_TEAM;
}

export function setRoleModel(team: TeamConfig, provider: Provider, role: AgentRole, modelId: string): TeamConfig {
  const model = findModel(modelId);
  if (!model || model.provider !== provider) return team;
  const prev = team[role].effort;
  const effort = prev !== null && model.efforts.includes(prev) ? prev : model.defaultEffort;
  return { ...team, [role]: { modelId, effort } };
}

export function setRoleEffort(team: TeamConfig, role: AgentRole, effort: Effort): TeamConfig {
  const model = findModel(team[role].modelId);
  if (!model || !model.efforts.includes(effort)) return team;
  return { ...team, [role]: { ...team[role], effort } };
}

function normalizeRole(raw: unknown, provider: Provider, fallback: RoleSetting): RoleSetting {
  if (typeof raw !== 'object' || raw === null) return fallback;
  const modelId: unknown = Reflect.get(raw, 'modelId');
  const effort: unknown = Reflect.get(raw, 'effort');
  const model = typeof modelId === 'string' ? findModel(modelId) : undefined;
  if (!model || model.provider !== provider) return fallback;
  const e = EFFORT_LEVELS.find((x) => x === effort);
  return { modelId: model.id, effort: e !== undefined && model.efforts.includes(e) ? e : model.defaultEffort };
}

export function normalizeTeam(raw: unknown, provider: Provider): TeamConfig {
  const base = defaultTeamFor(provider);
  if (provider === 'scripted' || typeof raw !== 'object' || raw === null) return base;
  return {
    commander: normalizeRole(Reflect.get(raw, 'commander'), provider, base.commander),
    production: normalizeRole(Reflect.get(raw, 'production'), provider, base.production),
    combat: normalizeRole(Reflect.get(raw, 'combat'), provider, base.combat),
  };
}

