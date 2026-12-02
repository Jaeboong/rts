import Anthropic from '@anthropic-ai/sdk';

// Same request/response shape as the Nanoclaw /api/agent-message bridge, so the
// game's LLM players only swap their endpoint to go direct to the API.
export interface AgentRequest {
  readonly message: string;
  readonly systemPrompt: string;
  readonly model: string;
  readonly effort?: Effort;
  readonly fast: boolean;
  readonly timeoutMs: number;
}

export type AgentReply =
  | { readonly success: true; readonly output: string }
  | { readonly success: false; readonly error: string };

type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const DEFAULT_MODEL = 'claude-opus-5-5';
const DEFAULT_TIMEOUT_MS = 120000;
const MAX_TIMEOUT_MS = 300000;
const MAX_TOKENS = 16000;
// Haiku has no server-side refusal fallback; every other catalog model does.
const NO_FALLBACK_PREFIX = 'claude-haiku-';

export function parseAgentRequest(raw: unknown): AgentRequest | string {
  if (typeof raw !== 'object' || raw === null) return 'body must be an object';
  const message: unknown = Reflect.get(raw, 'message');
  const systemPrompt: unknown = Reflect.get(raw, 'systemPrompt');
  const model: unknown = Reflect.get(raw, 'model');
  const effort: unknown = Reflect.get(raw, 'effort');
  const speed: unknown = Reflect.get(raw, 'speed');
  const timeoutMs: unknown = Reflect.get(raw, 'timeoutMs');
  if (typeof message !== 'string' || message.length === 0) return 'missing "message"';
  if (typeof systemPrompt !== 'string' || systemPrompt.length === 0) return 'missing "systemPrompt"';
  if (model !== undefined && (typeof model !== 'string' || !/^claude-[a-z0-9-]+$/.test(model))) {
    return 'invalid "model"';
  }
  const e = EFFORTS.find((x) => x === effort);
  return {
    message,
    systemPrompt,
    model: typeof model === 'string' ? model : DEFAULT_MODEL,
    ...(e !== undefined ? { effort: e } : {}),
    fast: speed === 'fast',
    timeoutMs:
      typeof timeoutMs === 'number' && timeoutMs > 0 ? Math.min(timeoutMs, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS,
  };
}

export type CreateMessage = (
  params: Anthropic.Beta.MessageCreateParamsNonStreaming,
  opts: { readonly timeout: number },
) => Promise<Anthropic.Beta.BetaMessage>;

export function sdkCreateMessage(apiKey: string): CreateMessage {
  const client = new Anthropic({ apiKey, maxRetries: 1 });
  return (params, opts) => client.beta.messages.create(params, { timeout: opts.timeout });
}

export function buildParams(req: AgentRequest): Anthropic.Beta.MessageCreateParamsNonStreaming {
  const withFallback = !req.model.startsWith(NO_FALLBACK_PREFIX);
  return {
    model: req.model,
    max_tokens: MAX_TOKENS,
    // Role prompts are identical every call; caching them cuts input cost ~10x.
    system: [{ type: 'text', text: req.systemPrompt, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: req.message }],
    ...(req.effort !== undefined ? { output_config: { effort: req.effort } } : {}),
    ...(req.fast ? { speed: 'fast' as const } : {}),
    ...(withFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
  };
}

export async function runAgentRequest(create: CreateMessage, req: AgentRequest): Promise<AgentReply> {
  try {
    const msg = await create(buildParams(req), { timeout: req.timeoutMs });
    if (msg.stop_reason === 'refusal') return { success: false, error: 'model refused the request' };
    const output = msg.content
      .flatMap((b) => (b.type === 'text' ? [b.text] : []))
      .join('')
      .trim();
    return { success: true, output };
  } catch (err: unknown) {
    if (err instanceof Anthropic.APIError) {
      console.warn(`[anthropic] ${req.model} HTTP ${String(err.status)}: ${err.message}`);
      return { success: false, error: `Anthropic API ${String(err.status)}: ${err.message}` };
    }
    console.warn(`[anthropic] ${req.model} request failed`, err);
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}
