import { EventTracker } from '../event-tracker';
import type { PromptContext } from '../prompt';
import { buildCommanderPrompt } from '../prompts/commander-prompt';
import { summarizeState } from '../state-summary';
import type { GameView, LLMExchange } from '../types';
import type { Team } from '../../../types';

import { parseDirective } from './directive-parser';
import commanderSystemPromptText from './system-prompts/commander.md?raw';
import type { Agent, AgentEffort, AgentRunContext, Directive } from './types';
import { openclawHeaders } from '../llm-options';

export interface CommanderAgentOpts {
  /** Injectable fetch for tests; defaults to globalThis.fetch.bind(globalThis). */
  readonly fetchFn?: typeof fetch;
  /** Injectable clock; defaults to performance.now. Used for exchange timestamps. */
  readonly nowFn?: () => number;
  /** OpenAI-compatible model id. Default reads VITE_OPENCLAW_AGENT_ID. */
  readonly model?: string;
  /** Upstream provider model (e.g. openai-codex/gpt-5.4) sent as the gateway override header. */
  readonly upstreamModel?: string;
  /** Endpoint URL. Default '/api/openclaw'. */
  readonly endpoint?: string;
  /** Directive-history depth. Default 5. */
  readonly historyDepth?: number;
  /** Override the system prompt at construction (tests, fixtures). */
  readonly systemPromptText?: string;
  /**
   * Team perspective for the EventTracker (controls "my deaths" attribution).
   * Default 'enemy' — matches MultiAgentPlayer's expected enemy-AI usage. Tests
   * leave it at the default; main.ts will pass the player's actual team.
   */
  readonly team?: Team;
}

interface OpenAIChatCompletion {
  readonly choices?: ReadonlyArray<{
    readonly message?: { readonly content?: string };
  }>;
  readonly error?: { readonly message?: string } | string;
}

const REQUEST_TIMEOUT_MS = 120000;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Commander agent — Phase 64-D. Strategic-only. Chain-fire (no heartbeat
 * throttle, single-channel inFlight gate); fires a Chat Completions request
 * with reasoning_effort='high' and a Commander-only user prompt. Parses the
 * response as a Directive (NOT an AICommand list) and updates `latestDirective`
 * + `directiveHistory`. Emits NO AICommands — `tick()` always returns `[]`.
 *
 * The orchestrator (MultiAgentPlayer) polls `latestDirective()` each tick and
 * pushes the value into its held directive, which the Production/Combat agents
 * then read out of their AgentRunContext.
 */
export class CommanderAgent implements Agent {
  readonly name = 'commander';
  readonly effort: AgentEffort = 'high';

  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;
  private readonly model: string;
  private readonly upstreamModel: string | undefined;
  private readonly endpoint: string;
  private readonly historyDepth: number;
  private readonly systemPromptText: string;
  private readonly historyCap = 10;
  private readonly eventTracker: EventTracker;

  private inFlight = false;
  private exchanges: LLMExchange[] = [];
  private latest: Directive | null = null;
  private history: Directive[] = [];
  private inflightTickAtRequest = 0;

  constructor(opts: CommanderAgentOpts = {}) {
    this.fetchFn = opts.fetchFn ?? defaultFetch();
    this.nowFn = opts.nowFn ?? (() => performance.now());
    this.model = opts.model ?? defaultModel();
    this.upstreamModel = opts.upstreamModel;
    this.endpoint = opts.endpoint ?? '/api/openclaw';
    this.historyDepth = opts.historyDepth ?? 5;
    this.systemPromptText = opts.systemPromptText ?? commanderSystemPromptText;
    this.eventTracker = new EventTracker(opts.team ?? 'enemy');
  }

  tick(_now: number, ctx: AgentRunContext): readonly [] {
    if (!this.inFlight) {
      this.inflightTickAtRequest = ctx.view.tick;
      void this.requestDirective(ctx);
    }
    return [];
  }

  isInFlight(): boolean {
    return this.inFlight;
  }

  recentExchanges(): readonly LLMExchange[] {
    return this.exchanges;
  }

  /** Most recently parsed directive, or null until the first valid response. */
  latestDirective(): Directive | null {
    return this.latest;
  }

  /** Past N successfully parsed directives, oldest → newest. */
  directiveHistory(): readonly Directive[] {
    return this.history;
  }

  private async requestDirective(ctx: AgentRunContext): Promise<void> {
    this.inFlight = true;
    const promptCtx = this.buildPromptCtx(ctx.view);
    const userPrompt = buildCommanderPrompt(ctx.view, promptCtx, this.history);
    const exchange: Mutable<LLMExchange> = {
      tickAtRequest: ctx.view.tick,
      requestedAtMs: this.nowFn(),
      respondedAtMs: null,
      prompt: userPrompt,
      rawResponse: null,
      parsedCount: 0,
      status: 'pending',
    };
    this.pushExchange(exchange);
    try {
      const r = await this.fetchCommander(userPrompt);
      exchange.respondedAtMs = this.nowFn();
      if (!r.ok) {
        const detail = await safeReadText(r);
        console.warn(`[commander-agent] HTTP ${r.status} — ${detail}`);
        exchange.status = 'error';
        exchange.error = `HTTP ${r.status}`;
        return;
      }
      const data = (await r.json()) as OpenAIChatCompletion;
      const errorMsg = extractErrorMessage(data);
      if (errorMsg !== null) {
        console.warn('[commander-agent] response error', errorMsg);
        exchange.status = 'error';
        exchange.error = errorMsg;
        return;
      }
      const content = extractContent(data);
      exchange.rawResponse = content;
      if (content.length === 0) {
        exchange.status = 'error';
        exchange.error = 'empty response';
        return;
      }
      const parsed = parseDirective(content, this.inflightTickAtRequest);
      if (parsed.directive === null) {
        exchange.status = 'error';
        exchange.error = parsed.reason ?? 'directive parse failed';
        return;
      }
      exchange.parsedCount = 1;
      exchange.status = 'ok';
      this.latest = parsed.directive;
      this.history = [...this.history, parsed.directive].slice(-this.historyDepth);
    } catch (err) {
      console.warn('[commander-agent] request failed', err);
      exchange.respondedAtMs = this.nowFn();
      exchange.status = 'error';
      exchange.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.inFlight = false;
    }
  }

  private buildPromptCtx(view: GameView): PromptContext {
    const summary = summarizeState(view);
    const events = this.eventTracker.update(view);
    return {
      summary,
      recentEventsBrief: events.brief,
      recentEventsDetailed: events.detailed,
      mode: 'autonomous' as const,
    };
  }

  private async fetchCommander(userPrompt: string): Promise<Response> {
    return this.fetchFn(this.endpoint, {
      method: 'POST',
      headers: openclawHeaders(this.upstreamModel),
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: 'system', content: this.systemPromptText },
          { role: 'user', content: userPrompt },
        ],
        // Commander's strategic reasoning warrants the highest effort. Same
        // gateway-forwarding assumption as Production/Combat — if the gateway
        // strips this top-level field, we silently fall back to default.
        reasoning_effort: 'high',
        stream: false,
        timeoutMs: REQUEST_TIMEOUT_MS,
      }),
    });
  }

  private pushExchange(e: LLMExchange): void {
    this.exchanges = [e, ...this.exchanges].slice(0, this.historyCap);
  }
}

function defaultFetch(): typeof fetch {
  if (typeof globalThis.fetch !== 'function') {
    throw new Error('CommanderAgent: globalThis.fetch unavailable; pass opts.fetchFn');
  }
  return globalThis.fetch.bind(globalThis);
}

function defaultModel(): string {
  const envModel =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env === 'object' &&
    import.meta.env !== null &&
    typeof import.meta.env.VITE_OPENCLAW_AGENT_ID === 'string'
      ? import.meta.env.VITE_OPENCLAW_AGENT_ID
      : '';
  return envModel.length > 0 ? envModel : 'openclaw/default';
}

function extractContent(data: OpenAIChatCompletion): string {
  const choice = data.choices?.[0];
  const content = choice?.message?.content;
  return typeof content === 'string' ? content : '';
}

function extractErrorMessage(data: OpenAIChatCompletion): string | null {
  if (!data.error) return null;
  if (typeof data.error === 'string') return data.error;
  if (typeof data.error.message === 'string') return data.error.message;
  return 'unknown error';
}

async function safeReadText(r: Response): Promise<string> {
  try {
    return (await r.text()).slice(0, 200);
  } catch {
    return '<unreadable>';
  }
}
