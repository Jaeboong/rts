import type { DecisionRecord } from '../decision-history';
import { pushDecision } from '../decision-history';
import { buildCombatPrompt } from '../prompts/combat-prompt';
import { MILITARY_KINDS } from '../prompts/geometry';
import { SquadTracker, buildSquads } from '../prompts/squads';
import type { AICommand, CommandResult, GameView, LLMExchange } from '../types';

import { ExchangeLog, combatSignature, summarizeRejections } from './agent-core';
import { ChatClient, type ChatClientOpts } from './chat-client';
import { HarassManager, PushGate, holdPushes, type GateState } from './combat-control';
import { parseCombatReply } from './combat-parser';
import { Pacer, type Pacing } from './pacing';
import combatSystemPromptText from './system-prompts/combat.md?raw';
import type { Agent, AgentEffort, AgentRunContext, Directive } from './types';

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
  /** Leading commands the engine added itself; their outcomes are not fed back to the model. */
  readonly autoCount: number;
}

/**
 * Combat agent. Owns army movement. The engine groups units into squads and
 * the model replies with squad-level orders; the parser expands them into
 * attackMove commands against the squad membership the prompt showed, which
 * are buffered and drained on the next tick.
 *
 * Three things run in code rather than in the model, because a reply arrives
 * seconds after the state it was based on: the push gate (an ordered attack
 * waits for the commander's army goal and staging), the harass detachment,
 * and squad labels that stay stable between calls.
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
  private latestDirective: Directive | null = null;
  private readonly tracker = new SquadTracker('ABCDEFGH');
  private readonly gate = new PushGate();
  private readonly harass = new HarassManager();

  constructor(opts: CombatAgentOpts = {}) {
    this.client = new ChatClient('combat', opts);
    this.nowFn = opts.nowFn ?? (() => performance.now());
    this.historyDepth = opts.historyDepth ?? 5;
    this.systemPromptText = opts.systemPromptText ?? combatSystemPromptText;
    this.pacer = new Pacer(opts.pacing ?? DEFAULT_PACING);
  }

  tick(_now: number, ctx: AgentRunContext): readonly AICommand[] {
    this.latestView = ctx.view;
    this.latestDirective = ctx.directive;
    const auto = this.harass.update(ctx.view, ctx.directive);
    const gate = this.gate.update(ctx.view, ctx.directive);
    if (!this.inFlight && this.pending === null) this.maybeRequest(ctx, gate);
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

  private commandable(view: GameView): readonly GameView['myEntities'][number][] {
    const detached = this.harass.memberIds();
    return view.myEntities.filter((e) => MILITARY_KINDS.has(e.kind) && !detached.has(e.id));
  }

  private maybeRequest(ctx: AgentRunContext, gate: GateState): void {
    const view = ctx.view;
    const mine = this.commandable(view);
    if (mine.length === 0) return;
    const hostile = view.visibleEnemies.filter((e) => MILITARY_KINDS.has(e.kind));
    const squads = buildSquads(mine, hostile, view.mapInfo.cellPx, 'ABCDEFGH', this.tracker);
    const signature = `${combatSignature(view, ctx.directive, squads)}|${gate.released}`;
    if (!this.pacer.shouldFire(view.tick, signature)) return;
    this.pacer.markFired(view.tick, signature);
    void this.requestCommands(ctx, gate);
  }

  private async requestCommands(ctx: AgentRunContext, gate: GateState): Promise<void> {
    this.inFlight = true;
    const tickAtRequest = ctx.view.tick;
    const prompt = buildCombatPrompt(ctx.view, ctx.directive, {
      recent: ctx.recent,
      feedback: [...this.parserFeedback, ...this.applyFeedback],
      tracker: this.tracker,
      pushReleased: gate.released,
      harassIds: this.harass.memberIds(),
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
      const view = this.latestView ?? ctx.view;
      const parsed = parseCombatReply(result.content, view, prompt.squads);
      const held = holdPushes(
        parsed.commands,
        view,
        this.gate.update(view, this.latestDirective ?? ctx.directive),
      );
      this.parserFeedback = [...parsed.feedback, ...held.feedback];
      this.applyFeedback = [];
      if (parsed.parseError !== undefined) {
        exchange.status = 'error';
        exchange.error = parsed.parseError;
        return;
      }
      exchange.parsedCount = held.commands.length;
      exchange.status = 'ok';
      if (held.commands.length > 0) {
        this.pending = { tickAtRequest, commands: held.commands, autoCount: 0 };
      }
    } finally {
      this.inFlight = false;
    }
  }
}
