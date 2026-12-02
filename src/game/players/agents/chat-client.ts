import {
  nanoclawBodyFields,
  openclawHeaders,
  type LlmCallOptions,
} from '../llm-options';

import type { AgentEffort } from './types';

export type AgentRole = 'commander' | 'production' | 'combat';

// 'openclaw' speaks OpenAI chat completions to the OpenClaw gateway.
// 'nanoclaw' asks the Nanoclaw host for one fresh, tool-less Claude call: the
// role prompt replaces the agent's system prompt and no session is resumed,
// so context never accumulates however long the game runs.
// 'anthropic' sends the same body to the app's own server, which calls the
// Anthropic API directly with the configured key (no Nanoclaw/WSL needed).
export type ChatBackend = 'openclaw' | 'nanoclaw' | 'anthropic';

const DEFAULT_ENDPOINT: Record<ChatBackend, string> = {
  openclaw: '/api/openclaw',
  nanoclaw: '/api/nanoclaw',
  anthropic: '/api/anthropic',
};

export interface ChatClientOpts {
  readonly backend?: ChatBackend;
  /** Nanoclaw / Anthropic: model / effort / fast mode for this role. Effort defaults to the agent's own. */
  readonly llm?: LlmCallOptions;
  /** OpenClaw only: upstream provider model sent as the gateway override header. */
  readonly upstreamModel?: string;
  /** Injectable fetch for tests; defaults to globalThis.fetch.bind(globalThis). */
  readonly fetchFn?: typeof fetch;
  /** OpenAI-compatible model id. Defaults to the per-role env id, then the shared one. */
  readonly model?: string;
  /** Endpoint URL. Defaults to the backend's proxy path. */
  readonly endpoint?: string;
  readonly timeoutMs?: number;
}

export type ChatResult =
  | { readonly ok: true; readonly content: string }
  | { readonly ok: false; readonly error: string };

interface NanoclawReply {
  readonly success?: boolean;
  readonly output?: string;
  readonly error?: string;
}

interface OpenAIChatCompletion {
  readonly choices?: ReadonlyArray<{
    readonly message?: { readonly content?: string };
  }>;
  readonly error?: { readonly message?: string } | string;
}

const DEFAULT_TIMEOUT_MS = 120000;

const ROLE_ENV_KEY: Record<AgentRole, string> = {
  commander: 'VITE_OPENCLAW_AGENT_COMMANDER',
  production: 'VITE_OPENCLAW_AGENT_PRODUCTION',
  combat: 'VITE_OPENCLAW_AGENT_COMBAT',
};

function readEnv(key: string): string {
  const env: unknown =
    typeof import.meta !== 'undefined' ? import.meta.env : undefined;
  if (typeof env !== 'object' || env === null) return '';
  const value: unknown = Reflect.get(env, key);
  return typeof value === 'string' ? value : '';
}

// The gateway picks thinking level, tools and base prompt per agent id, so
// each role can point at its own minimal agent; unset roles share the default.
export function defaultModelFor(role: AgentRole): string {
  return readEnv(ROLE_ENV_KEY[role]) || readEnv('VITE_OPENCLAW_AGENT_ID') || 'openclaw/default';
}

export class ChatClient {
  private readonly fetchFn: typeof fetch;
  private readonly backend: ChatBackend;
  private readonly role: AgentRole;
  private readonly llm: LlmCallOptions;
  private readonly upstreamModel: string | undefined;
  private readonly model: string;
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly tag: string;

  constructor(role: AgentRole, opts: ChatClientOpts = {}) {
    if (opts.fetchFn === undefined && typeof globalThis.fetch !== 'function') {
      throw new Error(`${role} agent: globalThis.fetch unavailable; pass opts.fetchFn`);
    }
    this.fetchFn = opts.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.backend = opts.backend ?? 'openclaw';
    this.role = role;
    this.llm = opts.llm ?? {};
    this.upstreamModel = opts.upstreamModel;
    this.model = opts.model ?? defaultModelFor(role);
    this.endpoint = opts.endpoint ?? DEFAULT_ENDPOINT[this.backend];
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.tag = `[${role}-agent]`;
  }

  private requestBody(system: string, user: string, effort: AgentEffort): Record<string, unknown> {
    if (this.backend !== 'openclaw') {
      return {
        groupFolder: `rts-${this.role}`,
        message: user,
        systemPrompt: system,
        fresh: true,
        timeoutMs: this.timeoutMs,
        effort,
        ...nanoclawBodyFields(this.llm),
      };
    }
    return {
      model: this.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      // The OpenClaw gateway ignores this field and uses the agent's
      // configured thinking level; it is kept for OpenAI-compatible backends.
      reasoning_effort: effort,
      stream: false,
      timeoutMs: this.timeoutMs,
    };
  }

  async complete(system: string, user: string, effort: AgentEffort): Promise<ChatResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const r = await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers: openclawHeaders(this.backend === 'openclaw' ? this.upstreamModel : undefined),
        signal: controller.signal,
        body: JSON.stringify(this.requestBody(system, user, effort)),
      });
      if (!r.ok) {
        console.warn(`${this.tag} HTTP ${r.status} — ${await safeReadText(r)}`);
        return { ok: false, error: `HTTP ${r.status}` };
      }
      return this.backend !== 'openclaw'
        ? readNanoclawReply(await r.json(), this.tag)
        : readOpenAIReply(await r.json(), this.tag);
    } catch (err) {
      console.warn(`${this.tag} request failed`, err);
      if (controller.signal.aborted) {
        return { ok: false, error: `timed out after ${this.timeoutMs}ms` };
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      clearTimeout(timer);
    }
  }
}

function readOpenAIReply(data: OpenAIChatCompletion, tag: string): ChatResult {
  const errorMsg = extractErrorMessage(data);
  if (errorMsg !== null) {
    console.warn(`${tag} response error`, errorMsg);
    return { ok: false, error: errorMsg };
  }
  const content = data.choices?.[0]?.message?.content;
  return { ok: true, content: typeof content === 'string' ? content : '' };
}

function readNanoclawReply(data: NanoclawReply, tag: string): ChatResult {
  if (data.success === false) {
    console.warn(`${tag} response error`, data.error);
    return { ok: false, error: data.error ?? 'success=false' };
  }
  return { ok: true, content: typeof data.output === 'string' ? data.output : '' };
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
  } catch (err) {
    console.warn('[agent] could not read error body', err);
    return '<unreadable>';
  }
}
