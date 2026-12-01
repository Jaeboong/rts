export type LlmEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface LlmCallOptions {
  readonly model?: string;
  readonly effort?: LlmEffort;
  readonly fast?: boolean;
}

// Extra fields for the Nanoclaw /api/agent-message body. The host forwards
// model/effort to the Claude Agent SDK; speed='fast' is honored only on models
// that support fast mode.
export function nanoclawBodyFields(o: LlmCallOptions): Record<string, string> {
  const out: Record<string, string> = {};
  if (o.model) out.model = o.model;
  if (o.effort) out.effort = o.effort;
  if (o.fast) out.speed = 'fast';
  return out;
}

// The OpenClaw gateway reads its per-request model override from this header;
// the body `model` field only names the gateway agent.
export const OPENCLAW_MODEL_HEADER = 'x-openclaw-model';

export function openclawHeaders(upstreamModel: string | undefined): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (upstreamModel) headers[OPENCLAW_MODEL_HEADER] = upstreamModel;
  return headers;
}
