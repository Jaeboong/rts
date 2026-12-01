import { attachInspector } from '../game/players/inspector-broadcast';
import {
  createMultiAgentPlayer,
  type MultiAgentRoles,
} from '../game/players/multi-agent-factory';
import type { MultiAgentPlayer } from '../game/players/multi-agent-player';
import { NanoclawPlayer } from '../game/players/nanoclaw-player';
import { OpenClawPlayer } from '../game/players/openclaw-player';
import { ScriptedAI } from '../game/players/scripted-ai';
import type { Player } from '../game/players/types';
import type { World } from '../game/world';

import { toLlmCallOptions, type MatchConfig } from './match-config';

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

// VITE_CLAUDE_AGENTS='multi' selects the Commander + Production + Combat
// pipeline over Nanoclaw; each call is a fresh, tool-less request, so context
// does not accumulate. Otherwise the single conversational NanoclawPlayer.
function createClaudePlayer(cfg: MatchConfig): Player {
  if (import.meta.env.VITE_CLAUDE_AGENTS !== 'multi') {
    return new NanoclawPlayer('enemy', { intervalMs: cfg.aiIntervalMs, llm: toLlmCallOptions(cfg) });
  }
  // The lobby has one effort setting; leaving it out keeps each role's own
  // effort until the lobby offers per-role choices.
  const { model, fast } = toLlmCallOptions(cfg);
  const llm = { model, fast };
  return withInspector(
    createMultiAgentPlayer('enemy', 'nanoclaw', roles({ llm })),
    'claude',
  );
}

function createCodexPlayer(cfg: MatchConfig): Player {
  const upstreamModel = cfg.modelId ?? undefined;
  // VITE_OPENCLAW_AGENTS='multi' selects the Commander + Production + Combat
  // pipeline; otherwise the single-agent OpenClawPlayer.
  if (import.meta.env.VITE_OPENCLAW_AGENTS !== 'multi') {
    return new OpenClawPlayer('enemy', { intervalMs: cfg.aiIntervalMs, upstreamModel });
  }
  return withInspector(
    createMultiAgentPlayer('enemy', 'openclaw', roles({ upstreamModel })),
    'codex',
  );
}

function roles(same: NonNullable<MultiAgentRoles['commander']>): MultiAgentRoles {
  return { commander: same, production: same, combat: same };
}

function withInspector(player: MultiAgentPlayer, label: string): MultiAgentPlayer {
  console.info(`[ai] using multi-agent player (${label}: commander + production + combat)`);
  if (import.meta.env.DEV) {
    attachInspector(player);
    console.info('[ai] attached inspector broadcaster (channel: rts2-ai-inspector)');
  }
  return player;
}
