import { buildCommanderPrompt } from '../prompts/commander-prompt';
import type { GameView, LLMExchange } from '../types';

import { ExchangeLog, commanderSignature } from './agent-core';
import { ChatClient, type ChatClientOpts } from './chat-client';
import { parseDirective } from './directive-parser';
import { Pacer, type Pacing } from './pacing';
import commanderSystemPromptText from './system-prompts/commander.md?raw';
import type { Agent, AgentEffort, AgentRunContext, Directive } from './types';

export interface CommanderAgentOpts extends ChatClientOpts {
  /** Injectable clock; defaults to performance.now. Used for exchange timestamps. */
  readonly nowFn?: () => number;
  /** Directive-history depth. Default 6. */
  readonly historyDepth?: number;
  /** Override the system prompt at construction (tests, fixtures). */
  readonly systemPromptText?: string;
  readonly pacing?: Pacing;
}

// 5s floor between calls, 25s heartbeat: strategy rarely changes faster, and
// spacing calls leaves room to run this agent at a high thinking level.
const DEFAULT_PACING: Pacing = { minGapTicks: 100, heartbeatTicks: 500 };

/**
 * Commander agent. Strategic only: asks the model for a Directive when the
 * strategic picture changes, parses and validates it against the live view,
 * and exposes it through `latestDirective()` for the orchestrator to hand to
 * the Production and Combat agents. Emits no commands itself.
 */
export class CommanderAgent implements Agent {
  readonly name = 'commander';
  readonly effort: AgentEffort = 'high';

  private readonly client: ChatClient;
  private readonly nowFn: () => number;
  private readonly historyDepth: number;
  private readonly systemPromptText: string;
  private readonly pacer: Pacer;
  private readonly log = new ExchangeLog();

  private inFlight = false;
  private latest: Directive | null = null;
  private history: Directive[] = [];
  private feedback: readonly string[] = [];
  private latestView: GameView | null = null;

  constructor(opts: CommanderAgentOpts = {}) {
    this.client = new ChatClient('commander', opts);
    this.nowFn = opts.nowFn ?? (() => performance.now());
    this.historyDepth = opts.historyDepth ?? 6;
    this.systemPromptText = opts.systemPromptText ?? commanderSystemPromptText;
    this.pacer = new Pacer(opts.pacing ?? DEFAULT_PACING);
  }

  tick(_now: number, ctx: AgentRunContext): readonly [] {
    this.latestView = ctx.view;
    if (this.inFlight) return [];
    const signature = commanderSignature(ctx.view, this.latest);
    if (!this.pacer.shouldFire(ctx.view.tick, signature)) return [];
    this.pacer.markFired(ctx.view.tick, signature);
    void this.requestDirective(ctx);
    return [];
  }

  isInFlight(): boolean {
    return this.inFlight;
  }

  recentExchanges(): readonly LLMExchange[] {
    return this.log.recent();
  }

  /** Most recently parsed directive, or null until the first valid response. */
  latestDirective(): Directive | null {
    return this.latest;
  }

  /** Past successfully parsed directives, oldest → newest. */
  directiveHistory(): readonly Directive[] {
    return this.history;
  }

  private async requestDirective(ctx: AgentRunContext): Promise<void> {
    this.inFlight = true;
    const tickAtRequest = ctx.view.tick;
    const prompt = buildCommanderPrompt(ctx.view, {
      history: this.history,
      recent: ctx.recent,
      feedback: this.feedback,
    });
    const exchange = this.log.open(tickAtRequest, this.nowFn(), prompt);
    try {
      const result = await this.client.complete(this.systemPromptText, prompt, this.effort);
      exchange.respondedAtMs = this.nowFn();
      if (!result.ok) {
        exchange.status = 'error';
        exchange.error = result.error;
        return;
      }
      exchange.rawResponse = result.content;
      if (result.content.length === 0) {
        exchange.status = 'error';
        exchange.error = 'empty response';
        this.feedback = ['your last reply was empty; reply with one directive JSON object'];
        return;
      }
      const parsed = parseDirective(result.content, tickAtRequest, this.latestView ?? ctx.view);
      if (parsed.directive === null) {
        exchange.status = 'error';
        exchange.error = parsed.reason ?? 'directive parse failed';
        this.feedback = [`your last directive was rejected: ${exchange.error}`];
        return;
      }
      exchange.parsedCount = 1;
      exchange.status = 'ok';
      this.feedback = parsed.warnings;
      this.latest = parsed.directive;
      this.history = [...this.history, parsed.directive].slice(-this.historyDepth);
    } finally {
      this.inFlight = false;
    }
  }
}
