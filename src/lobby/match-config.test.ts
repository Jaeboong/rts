import { describe, expect, it } from 'vitest';

import {
  DEFAULT_MATCH_CONFIG,
  describeOpponent,
  normalizeMatchConfig,
  selectEffort,
  selectModel,
  selectProvider,
  setClaudeBackend,
  setFast,
  toLlmCallOptions,
} from './match-config';
import { MODEL_CATALOG } from './model-catalog';

const API = setClaudeBackend(DEFAULT_MATCH_CONFIG, 'api');

describe('model catalog', () => {
  it('offers only current Claude 5.x ids', () => {
    const claude = MODEL_CATALOG.filter((m) => m.provider === 'claude').map((m) => m.id);
    expect(claude).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']);
  });

  it('allows fast mode only on Opus 5.5 and Fable 5.2', () => {
    const fast = MODEL_CATALOG.filter((m) => m.supportsFast).map((m) => m.id);
    expect(fast).toEqual(['claude-opus-5-5', 'claude-fable-5-2']);
  });
});

describe('match config transitions', () => {
  it('switching provider resets model to that provider default', () => {
    const cfg = selectProvider(DEFAULT_MATCH_CONFIG, 'codex');
    expect(cfg.modelId).toBe('openai-codex/gpt-5.5');
    expect(cfg.effort).toBeNull();
    expect(cfg.fast).toBe(false);
  });

  it('scripted has no model', () => {
    const cfg = selectProvider(DEFAULT_MATCH_CONFIG, 'scripted');
    expect(cfg.modelId).toBeNull();
    expect(toLlmCallOptions(cfg)).toEqual({});
  });

  it('rejects a model from another provider', () => {
    expect(selectModel(DEFAULT_MATCH_CONFIG, 'openai-codex/gpt-5.4')).toBe(DEFAULT_MATCH_CONFIG);
  });

  it('turns fast off when moving to a model without fast', () => {
    const fastOpus = setFast(API, true);
    expect(fastOpus.fast).toBe(true);
    expect(selectModel(fastOpus, 'claude-sonnet-5-5').fast).toBe(false);
  });

  it('refuses to enable fast on an unsupported model', () => {
    const sonnet = selectModel(API, 'claude-sonnet-5-5');
    expect(setFast(sonnet, true).fast).toBe(false);
  });

  it('offers fast mode only on the Anthropic API connection', () => {
    expect(DEFAULT_MATCH_CONFIG.claudeBackend).toBe('nanoclaw');
    expect(setFast(DEFAULT_MATCH_CONFIG, true).fast).toBe(false);
    const fast = setFast(API, true);
    expect(fast.fast).toBe(true);
    expect(setClaudeBackend(fast, 'nanoclaw').fast).toBe(false);
  });

  it('keeps the Claude connection across provider switches and saves', () => {
    expect(selectProvider(selectProvider(API, 'codex'), 'claude').claudeBackend).toBe('api');
    expect(normalizeMatchConfig(JSON.parse(JSON.stringify(API))).claudeBackend).toBe('api');
    expect(normalizeMatchConfig({ claudeBackend: 'bogus' }).claudeBackend).toBe('nanoclaw');
    expect(normalizeMatchConfig({ provider: 'claude', fast: true }).fast).toBe(false);
    expect(normalizeMatchConfig({ provider: 'claude', claudeBackend: 'api', fast: true }).fast).toBe(true);
  });

  it('keeps a still-valid effort across model changes', () => {
    const high = selectEffort(DEFAULT_MATCH_CONFIG, 'high');
    expect(selectModel(high, 'claude-haiku-5-5').effort).toBe('high');
  });

  it('ignores effort for codex models', () => {
    const codex = selectProvider(DEFAULT_MATCH_CONFIG, 'codex');
    expect(selectEffort(codex, 'high').effort).toBeNull();
  });
});

describe('normalizeMatchConfig', () => {
  it('returns defaults for garbage', () => {
    expect(normalizeMatchConfig('nope')).toBe(DEFAULT_MATCH_CONFIG);
    expect(normalizeMatchConfig(null)).toBe(DEFAULT_MATCH_CONFIG);
  });

  it('drops a retired model id saved by an older build', () => {
    const cfg = normalizeMatchConfig({ provider: 'claude', modelId: 'claude-sonnet-4-6', effort: 'low' });
    expect(cfg.modelId).toBe('claude-opus-5-5');
    expect(cfg.effort).toBe('low');
  });

  it('drops an unknown map but keeps a listed one', () => {
    expect(normalizeMatchConfig({ mapKey: 'gone' }, ['a']).mapKey).toBe('_default_');
    expect(normalizeMatchConfig({ mapKey: 'a' }, ['a']).mapKey).toBe('a');
  });

  it('round-trips a full valid config', () => {
    const cfg = setFast(selectEffort(selectModel(API, 'claude-fable-5-2'), 'xhigh'), true);
    const full = { ...cfg, faction: 'axis' as const, gameSpeed: 2 as const, aiIntervalMs: 8000 as const };
    expect(normalizeMatchConfig(JSON.parse(JSON.stringify(full)))).toEqual(full);
  });
});

describe('toLlmCallOptions / describeOpponent', () => {
  it('maps a claude config to request options', () => {
    const cfg = setFast(API, true);
    expect(toLlmCallOptions(cfg)).toEqual({ model: 'claude-opus-5-5', effort: 'medium', fast: true });
    expect(describeOpponent(cfg)).toBe('Claude Opus 5.5 (API) · effort medium · fast');
    expect(describeOpponent(DEFAULT_MATCH_CONFIG)).toBe('Claude Opus 5.5 · effort medium');
  });
});
