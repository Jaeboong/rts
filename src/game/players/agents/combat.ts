import type { DecisionRecord } from '../decision-history';
import { pushDecision } from '../decision-history';
import { buildCombatPrompt } from '../prompts/combat-prompt';
import { MILITARY_KINDS } from '../prompts/geometry';
import { buildSquads } from '../prompts/squads';
import type { AICommand, CommandResult, GameView, LLMExchange } from '../types';

import { ExchangeLog, combatSignature, summarizeRejections } from './agent-core';
import { ChatClient, type ChatClientOpts } from './chat-client';
import { parseCombatReply } from './combat-parser';
import { Pacer, type Pacing } from './pacing';
import combatSystemPromptText from './system-prompts/combat.md?raw';
import type { Agent, AgentEffort, AgentRunContext } from './types';

export interface CombatAgentOpts extends ChatClientOpts {
  /** Injectable clock; defaults to performance.now. Used for exchange timestamps. */
  readonly nowFn?: () => number;
  /** Decision-history depth kept for the inspector. Default 5. */
  readonly historyDepth?: number;
  /** Override the system prompt at construction (tests, fixtures). */
  readonly systemPromptText?: string;
  readonly pacing?: Pacing;
}

// 2s floor, 10s heartbeat: tactics react to contact and new orders, and an
// army already walking to its destination needs no new call.
const DEFAULT_PACING: Pacing = { minGapTicks: 40, heartbeatTicks: 200 };

interface Batch {
  readonly tickAtRequest: number;
  readonly commands: readonly AICommand[];
}

/**
 * Combat agent. Owns army movement. The engine groups units into squads and
 * the model replies with squad-level orders; the parser expands them into
 * attackMove commands against the squad membership the prompt showed, which
 * are buffered and drained on the next tick.
 */
export class CombatAgent implements Agent {
  readonly name = 'combat';
  readonly effort: AgentEffort = 'low';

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

  constructor(opts: CombatAgentOpts = {}) {
    this.client = new ChatClient('combat', opts);
    this.nowFn = opts.nowFn ?? (() => performance.now());
    this.historyDepth = opts.historyDepth ?? 5;
    this.systemPromptText = opts.systemPromptText ?? combatSystemPromptText;
    this.pacer = new Pacer(opts.pacing ?? DEFAULT_PACING);
  }

  tick(_now: number, ctx: AgentRunContext): readonly AICommand[] {
    this.latestView = ctx.view;
    if (!this.inFlight && this.pending === null) this.maybeRequest(ctx);
    const batch = this.pending;
    if (batch === null) return [];
    this.pending = null;
    this.dispatched = batch;
    return batch.commands;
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
    this.applyFeedback = summarizeRejections(results);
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

  private maybeRequest(ctx: AgentRunContext): void {
    const view = ctx.view;
    const cellPx = view.mapInfo.cellPx;
    const mine = view.myEntities.filter((e) => MILITARY_KINDS.has(e.kind));
    if (mine.length === 0) return;
    const hostile = view.visibleEnemies.filter((e) => MILITARY_KINDS.has(e.kind));
    const signature = combatSignature(
      view,
      ctx.directive,
      buildSquads(mine, hostile, cellPx, 'ABCDEFGH'),
    );
    if (!this.pacer.shouldFire(view.tick, signature)) return;
    this.pacer.markFired(view.tick, signature);
    void this.requestCommands(ctx);
  }

  private async requestCommands(ctx: AgentRunContext): Promise<void> {
    this.inFlight = true;
    const tickAtRequest = ctx.view.tick;
    const prompt = buildCombatPrompt(ctx.view, ctx.directive, {
      recent: ctx.recent,
      feedback: [...this.parserFeedback, ...this.applyFeedback],
    });
    const exchange = this.log.open(tickAtRequest, this.nowFn(), prompt.text);
    try {
      const result = await this.client.complete(this.systemPromptText, prompt.text, this.effort);
      exchange.respondedAtMs = this.nowFn();
      if (!result.ok) {
        exchange.status = 'error';
        exchange.error = result.error;
        return;
      }
      exchange.rawResponse = result.content;
      const parsed = parseCombatReply(result.content, this.latestView ?? ctx.view, prompt.squads);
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
        this.pending = { tickAtRequest, commands: parsed.commands };
      }
    } finally {
      this.inFlight = false;
    }
  }
}
