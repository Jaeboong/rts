import {
  defaultModelFor,
  EFFORT_LEVELS,
  findModel,
  type Effort,
  type ModelOption,
  type Provider,
} from './model-catalog';
import type { LlmCallOptions } from '../game/players/llm-options';

export type Faction = 'allies' | 'axis';
export type StartingResources = 'low' | 'standard' | 'high';
export type GameSpeed = 1 | 2 | 4;

export const AI_INTERVAL_CHOICES_MS = [3000, 5000, 8000, 12000] as const;
export type AiIntervalMs = (typeof AI_INTERVAL_CHOICES_MS)[number];

export const DEFAULT_MAP = '_default_';

export interface MatchConfig {
  readonly mapKey: string;
  readonly provider: Provider;
  readonly modelId: string | null;
  readonly effort: Effort | null;
  readonly fast: boolean;
  readonly faction: Faction;
  readonly startingResources: StartingResources;
  readonly gameSpeed: GameSpeed;
  readonly aiIntervalMs: AiIntervalMs;
}

export const STARTING_RESOURCES: Record<StartingResources, { readonly minerals: number; readonly gas: number }> = {
  low: { minerals: 200, gas: 0 },
  standard: { minerals: 400, gas: 200 },
  high: { minerals: 1000, gas: 500 },
};

export const DEFAULT_MATCH_CONFIG: MatchConfig = {
  mapKey: DEFAULT_MAP,
  provider: 'claude',
  modelId: 'claude-opus-5-5',
  effort: 'medium',
  fast: false,
  faction: 'allies',
  startingResources: 'standard',
  gameSpeed: 1,
  aiIntervalMs: 5000,
};

function modelDefaults(model: ModelOption | undefined): Pick<MatchConfig, 'modelId' | 'effort' | 'fast'> {
  if (!model) return { modelId: null, effort: null, fast: false };
  return { modelId: model.id, effort: model.defaultEffort, fast: false };
}

export function selectProvider(cfg: MatchConfig, provider: Provider): MatchConfig {
  if (cfg.provider === provider) return cfg;
  return { ...cfg, provider, ...modelDefaults(defaultModelFor(provider)) };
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

export function setFast(cfg: MatchConfig, fast: boolean): MatchConfig {
  const model = cfg.modelId === null ? undefined : findModel(cfg.modelId);
  if (fast && !model?.supportsFast) return cfg;
  return { ...cfg, fast };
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
    mapKey: typeof r.mapKey === 'string' && (r.mapKey === DEFAULT_MAP || mapKeys.includes(r.mapKey)) ? r.mapKey : DEFAULT_MAP,
    faction: pick<Faction>(r.faction, ['allies', 'axis'], d.faction),
    startingResources: pick<StartingResources>(r.startingResources, ['low', 'standard', 'high'], d.startingResources),
    gameSpeed: pick<GameSpeed>(r.gameSpeed, [1, 2, 4], d.gameSpeed),
    aiIntervalMs: pick<AiIntervalMs>(r.aiIntervalMs, AI_INTERVAL_CHOICES_MS, d.aiIntervalMs),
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

export function describeOpponent(cfg: MatchConfig): string {
  if (cfg.provider === 'scripted') return 'Scripted AI';
  const model = cfg.modelId === null ? undefined : findModel(cfg.modelId);
  const name = `${cfg.provider === 'claude' ? 'Claude' : 'Codex'} ${model?.label ?? 'default'}`;
  const parts = [name];
  if (cfg.effort !== null) parts.push(`effort ${cfg.effort}`);
  if (cfg.fast) parts.push('fast');
  return parts.join(' · ');
}
