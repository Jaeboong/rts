import type { StepResult } from './lobby-controller';

export type BackendKind = 'claude' | 'codex' | 'anthropic';

// 'claude' / 'codex' POST to the server route that runs tools/start-{kind}.ps1
// and blocks until the backend answers (cold start can take ~90s for codex).
// 'anthropic' needs no process: it only checks the server has an API key.
export async function startBackend(kind: BackendKind): Promise<StepResult> {
  try {
    const res =
      kind === 'anthropic'
        ? await fetch('/api/anthropic/status')
        : await fetch('/api/start-backend', {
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
