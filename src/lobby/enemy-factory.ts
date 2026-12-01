import { CombatAgent } from '../game/players/agents/combat';
import { CommanderAgent } from '../game/players/agents/commander';
import { ProductionAgent } from '../game/players/agents/production';
import { attachInspector } from '../game/players/inspector-broadcast';
import { MultiAgentPlayer } from '../game/players/multi-agent-player';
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
      return new NanoclawPlayer('enemy', { intervalMs: cfg.aiIntervalMs, llm: toLlmCallOptions(cfg) });
    case 'codex':
      return createCodexPlayer(cfg);
  }
}

function createCodexPlayer(cfg: MatchConfig): Player {
  const upstreamModel = cfg.modelId ?? undefined;
  // VITE_OPENCLAW_AGENTS='multi' selects the Commander + Production + Combat
  // pipeline; otherwise the single-agent OpenClawPlayer.
  if (import.meta.env.VITE_OPENCLAW_AGENTS !== 'multi') {
    return new OpenClawPlayer('enemy', { intervalMs: cfg.aiIntervalMs, upstreamModel });
  }
  console.info('[ai] using multi-agent player (commander+production+combat, chain-fire)');
  const player = new MultiAgentPlayer('enemy', {
    commander: new CommanderAgent({ team: 'enemy', upstreamModel }),
    production: new ProductionAgent({ upstreamModel }),
    combat: new CombatAgent({ upstreamModel }),
  });
  if (import.meta.env.DEV) {
    attachInspector(player);
    console.info('[ai] attached inspector broadcaster (channel: rts2-ai-inspector)');
  }
  return player;
}
