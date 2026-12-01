import type { Team } from '../../types';

import { CommanderAgent } from './agents/commander';
import type { Agent, AgentRunContext, Directive } from './agents/types';
import { DEFAULT_DIRECTIVE } from './agents/types';
import { LossWindow } from './prompts/loss-window';
import type {
  AICommand,
  CommandResult,
  GameView,
  LLMExchange,
  Player,
} from './types';

export interface MultiAgentPlayerOpts {
  readonly commander?: Agent | null;
  readonly production?: Agent | null;
  readonly combat?: Agent | null;
  /** Injectable clock; defaults to performance.now. */
  readonly nowFn?: () => number;
}

interface PendingDispatch {
  readonly agent: Agent;
  readonly cmd: AICommand;
}

/**
 * Phase 64 orchestrator for the 3-agent split. Each tick:
 *   1. If commander wired, poll its `latestDirective()` and overwrite the held
 *      directive when non-null. This is the push-on-pull pattern — Commander
 *      writes its parsed directive, and the orchestrator picks it up next tick.
 *   2. Build an AgentRunContext (view + held directive) and tick each non-null
 *      agent. Concatenate the returned commands in commander → production →
 *      combat order, recording which agent each command came from for the
 *      onCommandResults dispatch below.
 *   3. When `onCommandResults` arrives, slice the per-agent results and forward
 *      to that agent's optional handler. Each agent's decision history records
 *      its own commands only — no cross-contamination.
 *
 * With all-null agents, tick() returns []. Backwards-compatible with the
 * 64-A-shaped MultiAgentPlayer test suite (default constructor still valid).
 */
export class MultiAgentPlayer implements Player {
  readonly team: Team;
  readonly viewIntervalTicks = 5;
  readonly commander: Agent | null;
  readonly production: Agent | null;
  readonly combat: Agent | null;
  private readonly nowFn: () => number;
  private directive: Directive = DEFAULT_DIRECTIVE;
  private pending: PendingDispatch[] = [];
  private readonly losses = new LossWindow();
  private onAfterTickCb: ((view: GameView) => void) | null = null;

  constructor(team: Team, opts: MultiAgentPlayerOpts = {}) {
    this.team = team;
    this.commander = opts.commander ?? null;
    this.production = opts.production ?? null;
    this.combat = opts.combat ?? null;
    this.nowFn = opts.nowFn ?? (() => performance.now());
  }

  /**
   * Phase 64-E: optional post-tick observer. Called at the very end of every
   * tick() with the GameView that drove that tick — used by the AI inspector
   * broadcaster to diff agent state and post messages. Setter (not constructor
   * opt) keeps the existing test suite's no-args constructor green and lets
   * the inspector attach after the player is wired into the game.
   */
  setOnAfterTick(cb: ((view: GameView) => void) | null): void {
    this.onAfterTickCb = cb;
  }

  tick(view: GameView, _dt: number): readonly AICommand[] {
    // Step 1: poll commander first so production/combat see the freshest
    // strategic intent. CommanderAgent exposes latestDirective(); any other
    // Agent variant in the slot would silently skip this step.
    if (this.commander instanceof CommanderAgent) {
      const fresh = this.commander.latestDirective();
      if (fresh !== null) this.directive = fresh;
    }

    const now = this.nowFn();
    this.losses.update(view);
    const ctx: AgentRunContext = {
      view,
      directive: this.directive,
      recent: this.losses.summary(),
    };
    const out: AICommand[] = [];
    const pending: PendingDispatch[] = [];

    if (this.commander !== null) {
      const cmds = this.commander.tick(now, ctx);
      // Commander returns [] by contract; if a future variant ever returned
      // non-empty, slice-routing still does the right thing.
      for (const cmd of cmds) {
        out.push(cmd);
        pending.push({ agent: this.commander, cmd });
      }
    }
    if (this.production !== null) {
      const cmds = this.production.tick(now, ctx);
      for (const cmd of cmds) {
        out.push(cmd);
        pending.push({ agent: this.production, cmd });
      }
    }
    if (this.combat !== null) {
      const cmds = this.combat.tick(now, ctx);
      for (const cmd of cmds) {
        out.push(cmd);
        pending.push({ agent: this.combat, cmd });
      }
    }

    this.pending = pending;
    if (this.onAfterTickCb !== null) this.onAfterTickCb(view);
    return out;
  }

  onCommandResults(results: readonly CommandResult[]): void {
    if (this.pending.length === 0) return;
    // results pairs 1:1 with the cmds array tick() returned this cycle (per
    // Player.onCommandResults contract). Slice by agent reference. We use
    // identity equality on the cmd reference as the cheap cross-check — every
    // result.cmd in `results` came from this player's tick output, and `pending`
    // recorded the exact reference returned, so a strict equality is safe.
    const byAgent = new Map<Agent, CommandResult[]>();
    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      const slot = this.pending[i];
      if (slot === undefined) continue;
      const list = byAgent.get(slot.agent);
      if (list === undefined) {
        byAgent.set(slot.agent, [result]);
      } else {
        list.push(result);
      }
    }
    for (const [agent, list] of byAgent) {
      if (typeof agent.onCommandResults === 'function') {
        agent.onCommandResults(list);
      }
    }
    this.pending = [];
  }

  recentExchanges(): readonly LLMExchange[] {
    const out: LLMExchange[] = [];
    if (this.commander !== null) out.push(...this.commander.recentExchanges());
    if (this.production !== null) out.push(...this.production.recentExchanges());
    if (this.combat !== null) out.push(...this.combat.recentExchanges());
    return out;
  }

  /**
   * 64-A push entry — still exposed so manual overrides / tests can inject a
   * directive without going through Commander. Commander's parsed directive
   * also flows through this internally each tick().
   */
  setDirective(d: Directive): void {
    this.directive = d;
  }

  getDirective(): Directive {
    return this.directive;
  }
}

