import type { DecisionRecord } from '../decision-history';
import { pushDecision } from '../decision-history';
import { formatCostLines } from '../prompts/costs';
import { buildProductionPrompt } from '../prompts/production-prompt';
import type { AICommand, CommandResult, GameView, LLMExchange } from '../types';

import { ExchangeLog, productionSignature, summarizeRejections } from './agent-core';
import { AutoRally } from './auto-rally';
import { ChatClient, type ChatClientOpts } from './chat-client';
import { Pacer, type Pacing } from './pacing';
import { parseProductionReply } from './production-parser';
import productionSystemPromptText from './system-prompts/production.md?raw';
import type { Agent, AgentEffort, AgentRunContext } from './types';

export interface ProductionAgentOpts extends ChatClientOpts {
  /** Injectable clock; defaults to performance.now. Used for exchange timestamps. */
  readonly nowFn?: () => number;
  /** Decision-history depth kept for the inspector. Default 5. */
  readonly historyDepth?: number;
  /** Override the system prompt at construction (tests, fixtures). */
  readonly systemPromptText?: string;
  readonly pacing?: Pacing;
}

// 3s floor, 10s heartbeat: queues are capped at a few units, so they need a
// refill roughly every production cycle even when nothing else changes.
const DEFAULT_PACING: Pacing = { minGapTicks: 60, heartbeatTicks: 200 };

interface Batch {
  readonly tickAtRequest: number;
  readonly commands: readonly AICommand[];
  /** Leading commands the engine added itself; their outcomes are not fed back to the model. */
  readonly autoCount: number;
}

/**
 * Production agent. Owns economy and unit production. The model replies with
 * intent-level commands (unit counts, node ids, cells); the parser expands
 * them into engine commands, which are buffered and drained on the next tick.
 * Parser and engine rejections are fed back in the next prompt.
 */
export class ProductionAgent implements Agent {
  readonly name = 'production';
  readonly effort: AgentEffort = 'medium';

  private readonly client: ChatClient;
  private readonly nowFn: () => number;
  private readonly historyDepth: number;
  private readonly systemPromptText: string;
  private readonly pacer: Pacer;
  private readonly log = new ExchangeLog();

  private pending: Batch | null = null;
  private dispatched: Batch | null = null;
  private inFlight = false;
  private decisions: readonly DecisionRecord[] = [];
  private parserFeedback: readonly string[] = [];
  private applyFeedback: readonly string[] = [];
  private latestView: GameView | null = null;
  private readonly rally = new AutoRally();

  constructor(opts: ProductionAgentOpts = {}) {
    this.client = new ChatClient('production', opts);
    this.nowFn = opts.nowFn ?? (() => performance.now());
    this.historyDepth = opts.historyDepth ?? 5;
    // Costs are static, so they ride in the cacheable system prompt, generated
    // from balance so the numbers cannot drift from the engine.
    this.systemPromptText =
      opts.systemPromptText ??
      [productionSystemPromptText, '## Costs', '', ...formatCostLines(), ''].join('\n');
    this.pacer = new Pacer(opts.pacing ?? DEFAULT_PACING);
  }

  tick(_now: number, ctx: AgentRunContext): readonly AICommand[] {
    this.latestView = ctx.view;
    if (!this.inFlight && this.pending === null) {
      const signature = productionSignature(ctx.view, ctx.directive);
      if (this.pacer.shouldFire(ctx.view.tick, signature)) {
        this.pacer.markFired(ctx.view.tick, signature);
        void this.requestCommands(ctx);
      }
    }
    const auto = this.rally.update(ctx.view, ctx.directive);
    const batch = this.pending;
    this.pending = null;
    const commands = batch === null ? auto : [...auto, ...batch.commands];
    if (commands.length === 0) return [];
    this.dispatched = {
      tickAtRequest: batch?.tickAtRequest ?? ctx.view.tick,
      commands,
      autoCount: auto.length,
    };
    return commands;
  }

  isInFlight(): boolean {
    return this.inFlight;
  }

  recentExchanges(): readonly LLMExchange[] {
    return this.log.recent();
  }

  recentDecisions(): readonly DecisionRecord[] {
    return [...this.decisions].reverse();
  }

  onCommandResults(results: readonly CommandResult[]): void {
    if (this.dispatched === null) return;
    this.applyFeedback = summarizeRejections(results.slice(this.dispatched.autoCount));
    this.decisions = pushDecision(
      this.decisions,
      {
        tickAtRequest: this.dispatched.tickAtRequest,
        results: results.map((r) => ({ cmd: r.cmd, ok: r.ok, reason: r.reason })),
      },
      this.historyDepth,
    );
    this.dispatched = null;
  }

  private async requestCommands(ctx: AgentRunContext): Promise<void> {
    this.inFlight = true;
    const tickAtRequest = ctx.view.tick;
    const prompt = buildProductionPrompt(ctx.view, ctx.directive, {
      feedback: [...this.parserFeedback, ...this.applyFeedback],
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
      const parsed = parseProductionReply(result.content, this.latestView ?? ctx.view);
      this.parserFeedback = parsed.feedback;
      this.applyFeedback = [];
      if (parsed.parseError !== undefined) {
        exchange.status = 'error';
        exchange.error = parsed.parseError;
        return;
      }
      exchange.parsedCount = parsed.commands.length;
      exchange.status = 'ok';
      if (parsed.commands.length > 0) {
        this.pending = { tickAtRequest, commands: parsed.commands, autoCount: 0 };
      }
    } finally {
      this.inFlight = false;
    }
  }
}
