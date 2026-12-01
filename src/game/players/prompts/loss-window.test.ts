import { beforeEach, describe, expect, it } from 'vitest';

import { LossWindow, formatLossLine } from './loss-window';
import { building, makeView, resetIds, unit } from './test-fixtures';

beforeEach(() => resetIds());

describe('LossWindow', () => {
  it('reports nothing on the first view', () => {
    const w = new LossWindow();
    w.update(makeView({ myEntities: [unit('marine', 1, 1)] }));
    expect(formatLossLine(w.summary())).toBeNull();
  });

  it('counts my vanished entities as lost and enemy ones as killed, by kind', () => {
    const w = new LossWindow();
    const m1 = unit('marine', 1, 1);
    const m2 = unit('marine', 2, 1);
    const rax = building('barracks', 10, 10);
    const e1 = unit('tank', 50, 50, { team: 'player' });
    w.update(makeView({ tick: 0, myEntities: [m1, m2, rax], visibleEnemies: [e1] }));
    w.update(makeView({ tick: 100, myEntities: [m2], visibleEnemies: [] }));
    expect(formatLossLine(w.summary())).toBe(
      'Last 60s: lost 1 marine, 1 barracks | killed 1 tank',
    );
  });

  it('drops samples older than the window', () => {
    const w = new LossWindow(200);
    const m1 = unit('marine', 1, 1);
    w.update(makeView({ tick: 0, myEntities: [m1] }));
    w.update(makeView({ tick: 5, myEntities: [] }));
    w.update(makeView({ tick: 300, myEntities: [] }));
    expect(formatLossLine(w.summary())).toBeNull();
  });
});
