import type { StepResult } from './lobby-controller';

// POSTs to the dev-server plugin that runs tools/start-{kind}.ps1 and blocks
// until the backend answers. Cold start can take ~90s for codex.
export async function startBackend(kind: 'claude' | 'codex'): Promise<StepResult> {
  try {
    const res = await fetch('/api/start-backend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind }),
    });
    const data: unknown = await res.json();
    const ok = typeof data === 'object' && data !== null && 'ok' in data && data.ok === true;
    const message = typeof data === 'object' && data !== null && 'message' in data && typeof data.message === 'string' ? data.message : '';
    return { ok: res.ok && ok, message };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
