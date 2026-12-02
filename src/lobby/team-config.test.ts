import { describe, expect, it } from 'vitest';

import {
  DEFAULT_MATCH_CONFIG,
  describeOpponent,
  normalizeMatchConfig,
  selectProvider,
  setAgentMode,
  setClaudeBackend,
  setFast,
  setTeam,
  toRoleCallOptions,
} from './match-config';
import { defaultTeamFor, normalizeTeam, setRoleEffort, setRoleModel } from './team-config';

const team = setAgentMode(DEFAULT_MATCH_CONFIG, 'team');

describe('team config', () => {
  it('defaults to a different Claude model per role', () => {
    expect(toRoleCallOptions(team)).toEqual({
      commander: { model: 'claude-opus-5-5', effort: 'high' },
      production: { model: 'claude-sonnet-5-5', effort: 'medium' },
      combat: { model: 'claude-haiku-5-5', effort: 'low' },
    });
  });

  it('sets model and effort for one role only', () => {
    const t1 = setRoleModel(team.team, 'claude', 'combat', 'claude-fable-5-2');
    const t2 = setRoleEffort(t1, 'combat', 'xhigh');
    expect(t2.combat).toEqual({ modelId: 'claude-fable-5-2', effort: 'xhigh' });
    expect(t2.commander).toEqual(team.team.commander);
  });

  it('rejects a model from another provider', () => {
    expect(setRoleModel(team.team, 'claude', 'commander', 'openai-codex/gpt-5.4')).toBe(team.team);
  });

  it('switching provider resets roles to that provider', () => {
    const codex = selectProvider(team, 'codex');
    expect(codex.agentMode).toBe('team');
    expect(codex.team).toEqual(defaultTeamFor('codex'));
    expect(selectProvider(team, 'scripted').agentMode).toBe('single');
  });

  it('fast applies only to roles whose model supports it', () => {
    const fast = setFast(setClaudeBackend(team, 'api'), true);
    expect(fast.fast).toBe(true);
    const opts = toRoleCallOptions(fast);
    expect(opts.commander.fast).toBe(true);
    expect(opts.combat.fast).toBeUndefined();
    const noFastTeam = setTeam(fast, setRoleModel(fast.team, 'claude', 'commander', 'claude-sonnet-5-5'));
    expect(noFastTeam.fast).toBe(false);
  });

  it('normalizes saved teams and drops unknown models', () => {
    const t = normalizeTeam({ commander: { modelId: 'claude-sonnet-4-6', effort: 'max' }, combat: { modelId: 'claude-opus-5-5', effort: 'max' } }, 'claude');
    expect(t.commander).toEqual(defaultTeamFor('claude').commander);
    expect(t.combat).toEqual({ modelId: 'claude-opus-5-5', effort: 'max' });
    expect(normalizeMatchConfig(JSON.parse(JSON.stringify(team)))).toEqual(team);
  });

  it('describes a team opponent with each role', () => {
    expect(describeOpponent(team)).toBe('Claude team · Cmd Opus 5.5/high · Prod Sonnet 5.5/medium · Cbt Haiku 5.5/low');
  });
});

describe('teamRoles', () => {
  it('maps Claude roles to per-role Nanoclaw options', async () => {
    const { teamRoles } = await import('./enemy-factory');
    expect(teamRoles(team)).toEqual({
      commander: { llm: { model: 'claude-opus-5-5', effort: 'high' } },
      production: { llm: { model: 'claude-sonnet-5-5', effort: 'medium' } },
      combat: { llm: { model: 'claude-haiku-5-5', effort: 'low' } },
    });
  });

  it('maps Codex roles to per-role upstream models', async () => {
    const { teamRoles } = await import('./enemy-factory');
    const codex = selectProvider(team, 'codex');
    expect(teamRoles(codex).combat).toEqual({ upstreamModel: 'openai-codex/gpt-5.4' });
  });
});
