import { describe, expect, it, vi } from 'vitest';

import { createMultiAgentPlayer } from './multi-agent-factory';
import { makeView } from './prompts/test-fixtures';

describe('createMultiAgentPlayer', () => {
  it('wires three role agents to the chosen backend with per-role options', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({ success: true, output: '[]' }));
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const player = createMultiAgentPlayer('enemy', 'nanoclaw', {
      commander: { llm: { model: 'claude-opus-5-5', effort: 'xhigh' } },
      production: { llm: { model: 'claude-haiku-5-5' } },
    });
    expect(player.commander?.name).toBe('commander');
    expect(player.production?.name).toBe('production');
    expect(player.combat?.name).toBe('combat');
    player.tick(makeView(), 0.05);
    await new Promise((r) => setTimeout(r, 0));
    const byGroup = new Map(bodies.map((b) => [b.groupFolder, b]));
    expect(byGroup.get('rts-commander')).toMatchObject({ model: 'claude-opus-5-5', effort: 'xhigh' });
    expect(byGroup.get('rts-production')).toMatchObject({ model: 'claude-haiku-5-5', effort: 'medium' });
    expect(byGroup.has('rts-combat')).toBe(false);
    vi.unstubAllGlobals();
  });
});
