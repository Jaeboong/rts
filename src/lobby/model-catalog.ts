export type Provider = 'claude' | 'codex' | 'scripted';

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORT_LEVELS)[number];

export interface ModelOption {
  readonly id: string;
  readonly provider: Exclude<Provider, 'scripted'>;
  readonly label: string;
  readonly blurb: string;
  readonly efforts: readonly Effort[];
  readonly defaultEffort: Effort | null;
  readonly supportsFast: boolean;
  readonly badge?: 'recommended' | 'flagship';
}

// Claude ids/efforts/fast support follow the Anthropic model table (2026-11).
// Fast mode is only offered on Opus 5.5 and Fable 5.2.
const CLAUDE_MODELS: readonly ModelOption[] = [
  {
    id: 'claude-opus-5-5',
    provider: 'claude',
    label: 'Opus 5.5',
    blurb: 'Strongest strategist for real-time play',
    efforts: EFFORT_LEVELS,
    defaultEffort: 'medium',
    supportsFast: true,
    badge: 'recommended',
  },
  {
    id: 'claude-sonnet-5-5',
    provider: 'claude',
    label: 'Sonnet 5.5',
    blurb: 'Balanced speed and judgement',
    efforts: EFFORT_LEVELS,
    defaultEffort: 'medium',
    supportsFast: false,
  },
  {
    id: 'claude-haiku-5-5',
    provider: 'claude',
    label: 'Haiku 5.5',
    blurb: 'Fastest, cheapest decisions',
    efforts: EFFORT_LEVELS,
    defaultEffort: 'low',
    supportsFast: false,
  },
  {
    id: 'claude-fable-5-2',
    provider: 'claude',
    label: 'Fable 5.2',
    blurb: 'Most capable; slow turns, premium cost',
    efforts: EFFORT_LEVELS,
    defaultEffort: 'high',
    supportsFast: true,
    badge: 'flagship',
  },
];

// Codex models are whatever the OpenClaw gateway's openai-codex provider
// allows; reasoning depth is set by the gateway agent config, not per request.
const CODEX_MODELS: readonly ModelOption[] = [
  {
    id: 'openai-codex/gpt-5.5',
    provider: 'codex',
    label: 'GPT-5.5',
    blurb: 'Current Codex default; action-first',
    efforts: [],
    defaultEffort: null,
    supportsFast: false,
    badge: 'recommended',
  },
  {
    id: 'openai-codex/gpt-5.4',
    provider: 'codex',
    label: 'GPT-5.4',
    blurb: 'Previous generation; lighter and quicker',
    efforts: [],
    defaultEffort: null,
    supportsFast: false,
  },
];

export const MODEL_CATALOG: readonly ModelOption[] = [...CLAUDE_MODELS, ...CODEX_MODELS];

export function modelsFor(provider: Provider): readonly ModelOption[] {
  return MODEL_CATALOG.filter((m) => m.provider === provider);
}

export function findModel(id: string): ModelOption | undefined {
  return MODEL_CATALOG.find((m) => m.id === id);
}

export function defaultModelFor(provider: Provider): ModelOption | undefined {
  return modelsFor(provider)[0];
}
