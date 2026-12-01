export type JsonExtract =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: string };

// Pulls the first JSON array or object out of a model reply. Tolerates code
// fences and prose around the JSON, which a bare JSON.parse would discard whole.
export function extractJson(raw: string): JsonExtract {
  const text = stripFence(raw);
  if (text.length === 0) return { ok: false, reason: 'empty reply' };
  const direct = tryParse(text);
  if (direct.ok) return direct;
  const start = firstOpener(text);
  if (start < 0) return { ok: false, reason: 'reply contained no JSON' };
  const end = matchingClose(text, start);
  if (end < 0) return { ok: false, reason: 'reply JSON was cut off or unbalanced' };
  const inner = tryParse(text.slice(start, end + 1));
  return inner.ok ? inner : { ok: false, reason: 'reply was not valid JSON' };
}

function stripFence(raw: string): string {
  const fence = /```(?:json)?\s*([\s\S]*?)\s*```/m.exec(raw);
  return (fence ? fence[1] : raw).trim();
}

function tryParse(text: string): JsonExtract {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch {
    return { ok: false, reason: 'reply was not valid JSON' };
  }
}

function firstOpener(text: string): number {
  const a = text.indexOf('[');
  const o = text.indexOf('{');
  if (a < 0) return o;
  if (o < 0) return a;
  return Math.min(a, o);
}

function matchingClose(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function asInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) ? v : null;
}

export function asCellPair(v: unknown): { cellX: number; cellY: number } | null {
  if (Array.isArray(v) && v.length === 2) {
    const x = asInt(v[0]);
    const y = asInt(v[1]);
    return x !== null && y !== null ? { cellX: x, cellY: y } : null;
  }
  if (isRecord(v)) {
    const x = asInt(v.cellX);
    const y = asInt(v.cellY);
    return x !== null && y !== null ? { cellX: x, cellY: y } : null;
  }
  return null;
}

export function commandList(value: unknown): readonly unknown[] | null {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.commands)) return value.commands;
  return null;
}
