import type { Team } from '../../types';

import type { AgentRole, ChatBackend } from './agents/chat-client';
import { CombatAgent } from './agents/combat';
import { CommanderAgent } from './agents/commander';
import { ProductionAgent } from './agents/production';
import type { LlmCallOptions } from './llm-options';
import { MultiAgentPlayer } from './multi-agent-player';

export interface RoleLlmConfig {
  /** Nanoclaw backend: model / effort / fast mode for this role. */
  readonly llm?: LlmCallOptions;
  /** OpenClaw backend: upstream provider model for this role. */
  readonly upstreamModel?: string;
}

export type MultiAgentRoles = Partial<Record<AgentRole, RoleLlmConfig>>;

// One place that wires the three role agents to a backend. A role without an
// entry uses the backend's default model and the role's own effort
// (commander high, production medium, combat low).
export function createMultiAgentPlayer(
  team: Team,
  backend: ChatBackend,
  roles: MultiAgentRoles = {},
): MultiAgentPlayer {
  return new MultiAgentPlayer(team, {
    commander: new CommanderAgent({ backend, ...roles.commander }),
    production: new ProductionAgent({ backend, ...roles.production }),
    combat: new CombatAgent({ backend, ...roles.combat }),
  });
}
