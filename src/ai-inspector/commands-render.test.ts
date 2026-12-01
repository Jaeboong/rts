import { describe, expect, it } from 'vitest';

import type { LLMExchange } from '../game/players/types';

import { renderCommandsInto, tryParseCommands } from './commands-render';

function exchange(raw: string): LLMExchange {
  return {
    tickAtRequest: 100,
    requestedAtMs: 0,
    respondedAtMs: 1,
    prompt: '',
    rawResponse: raw,
    parsedCount: 0,
    status: 'ok',
  };
}

function render(raw: string): string[] {
  const body = document.createElement('div');
  const cmds = tryParseCommands(raw);
  if (cmds === undefined) return [];
  renderCommandsInto({ directiveBody: body, commandMap: new Map() }, exchange(raw), cmds, undefined);
  return [...body.querySelectorAll('li')].map((li) => li.textContent ?? '');
}

describe('commands panel', () => {
  it('prints intent-level replies verbatim instead of reading missing engine fields', () => {
    const lines = render(
      JSON.stringify([
        { type: 'produce', unit: 'marine', count: 6 },
        { type: 'build', building: 'refinery', nodeId: 7 },
        { type: 'setRally', buildingId: 43, cell: [140, 70] },
        { squad: 'A', to: [117, 225] },
      ]),
    );
    expect(lines).toEqual([
      '{"type":"produce","unit":"marine","count":6}',
      '{"type":"build","building":"refinery","nodeId":7}',
      '{"type":"setRally","buildingId":43,"cell":[140,70]}',
      '{"squad":"A","to":[117,225]}',
    ]);
  });

  it('still formats full engine commands', () => {
    expect(render('[{"type":"produce","buildingId":11,"unit":"worker"}]')).toEqual([
      'produce(11 → worker)',
    ]);
  });
});
