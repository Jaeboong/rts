import { attachInspector } from '../game/players/inspector-broadcast';
import {
  createMultiAgentPlayer,
  type MultiAgentRoles,
  type RoleLlmConfig,
} from '../game/players/multi-agent-factory';
import type { MultiAgentPlayer } from '../game/players/multi-agent-player';
import { NanoclawPlayer } from '../game/players/nanoclaw-player';
import { OpenClawPlayer } from '../game/players/openclaw-player';
import { ScriptedAI } from '../game/players/scripted-ai';
import type { Player } from '../game/players/types';
import type { World } from '../game/world';

import { toLlmCallOptions, toRoleCallOptions, type MatchConfig } from './match-config';
import { AGENT_ROLES, type AgentRole } from './team-config';

export function createEnemyPlayer(cfg: MatchConfig, world: World): Player {
  switch (cfg.provider) {
    case 'scripted':
      return new ScriptedAI('enemy', world);
    case 'claude':
      return createClaudePlayer(cfg);
    case 'codex':
      return createCodexPlayer(cfg);
  }
}

// Lobby "3-agent team": Commander + Production + Combat, each with its own
// model and effort. Claude calls are fresh, tool-less Nanoclaw requests, so
// context does not accumulate. "Single agent" keeps one conversational player.
function createClaudePlayer(cfg: MatchConfig): Player {
  if (cfg.agentMode !== 'team') {
    return new NanoclawPlayer('enemy', { intervalMs: cfg.aiIntervalMs, llm: toLlmCallOptions(cfg) });
  }
  return withInspector(createMultiAgentPlayer('enemy', 'nanoclaw', teamRoles(cfg)), 'claude');
}

function createCodexPlayer(cfg: MatchConfig): Player {
  if (cfg.agentMode !== 'team') {
    return new OpenClawPlayer('enemy', { intervalMs: cfg.aiIntervalMs, upstreamModel: cfg.modelId ?? undefined });
  }
  return withInspector(createMultiAgentPlayer('enemy', 'openclaw', teamRoles(cfg)), 'codex');
}

export function teamRoles(cfg: MatchConfig): MultiAgentRoles {
  const opts = toRoleCallOptions(cfg);
  const out: Partial<Record<AgentRole, RoleLlmConfig>> = {};
  for (const role of AGENT_ROLES) {
    out[role] = cfg.provider === 'codex' ? { upstreamModel: opts[role].model } : { llm: opts[role] };
  }
  return out;
}

function withInspector(player: MultiAgentPlayer, label: string): MultiAgentPlayer {
  console.info(`[ai] using multi-agent player (${label}: commander + production + combat)`);
  if (import.meta.env.DEV) {
    attachInspector(player);
    console.info('[ai] attached inspector broadcaster (channel: rts2-ai-inspector)');
  }
  return player;
}
