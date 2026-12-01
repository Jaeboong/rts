import { BUILDING_DEFS, UNIT_DEFS } from '../../balance';
import type { DecisionRecord } from '../decision-history';
import { pushDecision } from '../decision-history';
import { parseCommands } from '../parser';
import type { PromptContext } from '../prompt';
import { buildCombatPrompt } from '../prompts/combat-prompt';
import type {
  AICommand,
  CommandResult,
  GameView,
  LLMExchange,
  ViewEntity,
} from '../types';

import combatSystemPromptText from './system-prompts/combat.md?raw';
import type { Agent, AgentEffort, AgentRunContext } from './types';
import { openclawHeaders } from '../llm-options';

export interface CombatAgentOpts {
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
  /** Decision-history depth. Default 5. */
  readonly historyDepth?: number;
  /** Override the system prompt at construction (tests, fixtures). */
  readonly systemPromptText?: string;
}

interface OpenAIChatCompletion {
  readonly choices?: ReadonlyArray<{
    readonly message?: { readonly content?: string };
  }>;
  readonly error?: { readonly message?: string } | string;
}

const REQUEST_TIMEOUT_MS = 120000;

const MILITARY_KINDS: ReadonlySet<string> = new Set([
  'marine',
  'tank',
  'tank-light',
  'medic',
]);
const UNIT_KIND_SET: ReadonlySet<string> = new Set(Object.keys(UNIT_DEFS));
const BUILDING_KIND_SET: ReadonlySet<string> = new Set(Object.keys(BUILDING_DEFS));

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Combat agent — Phase 64-C. Chain-fire (no heartbeat throttle, single-channel
 * inFlight gate); fires a Chat Completions request with a system prompt loaded
 * from combat.md and a Combat-only user prompt, parses the response, applies a
 * domain filter that drops anything outside the combat surface (workers,
 * production, build, setRally), and buffers the survivors for the next tick().
 *
 * Lifecycle is parallel to OpenClawPlayer but trimmed: no warmup, no rally
 * tracking, no event-tracker (Combat doesn't own production decisions). The
 * Commander/Production agents handle those.
 */
export class CombatAgent implements Agent {
  readonly name = 'combat';
  readonly effort: AgentEffort = 'medium';

  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;
  private readonly model: string;
  private readonly upstreamModel: string | undefined;
  private readonly endpoint: string;
  private readonly historyDepth: number;
  private readonly systemPromptText: string;
  private readonly historyCap = 10;

  private buffer: AICommand[] = [];
  private inFlight = false;
  private exchanges: LLMExchange[] = [];
  private decisions: readonly DecisionRecord[] = [];
  private pendingDispatched: AICommand[] | null = null;
  private pendingDispatchedTick = 0;
  private inflightTickAtRequest = 0;

  constructor(opts: CombatAgentOpts = {}) {
    this.fetchFn = opts.fetchFn ?? defaultFetch();
    this.nowFn = opts.nowFn ?? (() => performance.now());
    this.model = opts.model ?? defaultModel();
    this.upstreamModel = opts.upstreamModel;
    this.endpoint = opts.endpoint ?? '/api/openclaw';
    this.historyDepth = opts.historyDepth ?? 5;
    this.systemPromptText = opts.systemPromptText ?? combatSystemPromptText;
  }

  tick(_now: number, ctx: AgentRunContext): readonly AICommand[] {
    if (!this.inFlight) {
      this.inflightTickAtRequest = ctx.view.tick;
      void this.requestCommands(ctx);
    }
    const drained = this.buffer;
    this.buffer = [];
    if (drained.length > 0) {
      this.pendingDispatched = drained.slice();
      this.pendingDispatchedTick = this.inflightTickAtRequest;
    }
    return drained;
  }

  isInFlight(): boolean {
    return this.inFlight;
  }

  recentExchanges(): readonly LLMExchange[] {
    return this.exchanges;
  }

  recentDecisions(): readonly DecisionRecord[] {
    return [...this.decisions].reverse();
  }

  /**
   * Mirror of OpenClawPlayer.onCommandResults — for 64-C the orchestrator
   * (MultiAgentPlayer) does not yet route per-agent results, so this is wired
   * defensively. 64-D will route the slice that came from Combat into here.
   */
  onCommandResults(results: readonly CommandResult[]): void {
    if (this.pendingDispatched === null) return;
    const record: DecisionRecord = {
      tickAtRequest: this.pendingDispatchedTick,
      results: results.map((r) => ({ cmd: r.cmd, ok: r.ok, reason: r.reason })),
    };
    this.decisions = pushDecision(this.decisions, record, this.historyDepth);
    this.pendingDispatched = null;
  }

  private async requestCommands(ctx: AgentRunContext): Promise<void> {
    this.inFlight = true;
    const promptCtx: PromptContext = {
      decisions: this.decisions,
      mode: 'autonomous' as const,
    };
    const userPrompt = buildCombatPrompt(ctx.view, promptCtx, ctx.directive);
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
      const r = await this.fetchCombat(userPrompt);
      exchange.respondedAtMs = this.nowFn();
      if (!r.ok) {
        const detail = await safeReadText(r);
        console.warn(`[combat-agent] HTTP ${r.status} — ${detail}`);
        exchange.status = 'error';
        exchange.error = `HTTP ${r.status}`;
        return;
      }
      const data = (await r.json()) as OpenAIChatCompletion;
      const errorMsg = extractErrorMessage(data);
      if (errorMsg !== null) {
        console.warn('[combat-agent] response error', errorMsg);
        exchange.status = 'error';
        exchange.error = errorMsg;
        return;
      }
      const content = extractContent(data);
      exchange.rawResponse = content;
      if (content.length === 0) {
        exchange.status = 'ok';
        return;
      }
      const cmds = parseCommands(content, ctx.view);
      const filtered = this.applyDomainFilter(cmds, ctx.view);
      exchange.parsedCount = filtered.length;
      exchange.status = 'ok';
      if (filtered.length > 0) this.buffer.push(...filtered);
    } catch (err) {
      console.warn('[combat-agent] request failed', err);
      exchange.respondedAtMs = this.nowFn();
      exchange.status = 'error';
      exchange.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.inFlight = false;
    }
  }

  private async fetchCombat(userPrompt: string): Promise<Response> {
    return this.fetchFn(this.endpoint, {
      method: 'POST',
      headers: openclawHeaders(this.upstreamModel),
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: 'system', content: this.systemPromptText },
          { role: 'user', content: userPrompt },
        ],
        // Assumption: the OpenClaw gateway forwards `reasoning_effort` to the
        // codex provider. If a future gateway version rejects unknown top-level
        // fields the request will still parse — we'd just silently fall back to
        // the gateway default effort. No crash path.
        reasoning_effort: 'medium',
        stream: false,
        timeoutMs: REQUEST_TIMEOUT_MS,
      }),
    });
  }

  /**
   * Drop anything outside the combat surface and record a per-rejection reason.
   * Pass-through:
   *   - move/attack/attackMove whose unitIds are ALL military
   *   - cancel against a military entity
   * Reject (with reason — recorded as a failed DecisionRecord entry):
   *   - gather/build/produce/setRally entirely
   *   - move/attack/attackMove with any worker id (whole command, not just the
   *     stray id — silent partial filter would let the LLM think its mixed
   *     command went through)
   *   - cancel against a non-military entity
   *   - any unknown command type (parser already filters these but defense)
   */
  private applyDomainFilter(
    cmds: readonly AICommand[],
    view: GameView,
  ): AICommand[] {
    const lookup = buildLookup(view);
    const allowed: AICommand[] = [];
    const rejections: { cmd: AICommand; reason: string }[] = [];
    for (const cmd of cmds) {
      const reject = this.classify(cmd, lookup);
      if (reject === null) allowed.push(cmd);
      else rejections.push({ cmd, reason: reject });
    }
    if (rejections.length > 0) {
      const record: DecisionRecord = {
        tickAtRequest: this.inflightTickAtRequest,
        results: rejections.map((r) => ({ cmd: r.cmd, ok: false, reason: r.reason })),
      };
      this.decisions = pushDecision(this.decisions, record, this.historyDepth);
    }
    return allowed;
  }

  private classify(cmd: AICommand, lookup: ViewLookup): string | null {
    switch (cmd.type) {
      case 'gather':
        return 'combat agent cannot command workers (gather)';
      case 'build':
        return 'combat agent cannot build';
      case 'produce':
        return 'combat agent cannot produce';
      case 'setRally':
        return 'combat agent cannot setRally';
      case 'move':
      case 'attack':
      case 'attackMove': {
        for (const id of cmd.unitIds) {
          const e = lookup.myEntities.get(id);
          if (e === undefined || !MILITARY_KINDS.has(e.kind)) {
            return 'combat agent cannot command workers';
          }
        }
        return null;
      }
      case 'cancel': {
        const e = lookup.myEntities.get(cmd.entityId);
        if (e === undefined || !MILITARY_KINDS.has(e.kind)) {
          return 'combat agent cannot cancel non-military';
        }
        return null;
      }
      default: {
        const _exhaustive: never = cmd;
        void _exhaustive;
        return 'unknown command type';
      }
    }
  }

  private pushExchange(e: LLMExchange): void {
    this.exchanges = [e, ...this.exchanges].slice(0, this.historyCap);
  }
}

interface ViewLookup {
  readonly myEntities: ReadonlyMap<number, ViewEntity>;
}

function buildLookup(view: GameView): ViewLookup {
  const myEntities = new Map<number, ViewEntity>();
  for (const e of view.myEntities) myEntities.set(e.id, e);
  // Buildings count toward myEntities; the parser already validates kind.
  // We also rely on UNIT_KIND_SET / BUILDING_KIND_SET being the universe of
  // valid kinds — anything outside both is unknown territory and falls into
  // the "not military" branch, which is the safe default.
  void UNIT_KIND_SET;
  void BUILDING_KIND_SET;
  return { myEntities };
}

function defaultFetch(): typeof fetch {
  if (typeof globalThis.fetch !== 'function') {
    throw new Error('CombatAgent: globalThis.fetch unavailable; pass opts.fetchFn');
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
