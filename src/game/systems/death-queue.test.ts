import { describe, expect, it } from 'vitest';

import { spawnUnit } from '../entities';
import { cellToPx, createWorld, markDead } from '../world';
import { runTick } from '../simulate';
import type { Game } from '../loop';

function runTickStub(world: ReturnType<typeof createWorld>): void {
  // simulate.runTick takes a Game but only reads .world; build the minimum.
  // Cast through unknown so we don't widen Game with optional fields.
  const game = { world } as unknown as Game;
  runTick(game);
}

describe('deathQueue + cleanupDead', () => {
  it('markDead enqueues the id and flips dead=true', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(5, 5));
    expect(w.deathQueue).toEqual([]);
    markDead(w, m.id);
    expect(m.dead).toBe(true);
    expect(w.deathQueue).toEqual([m.id]);
  });

  it('double markDead on the same id is idempotent — no duplicate in queue', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(5, 5));
    markDead(w, m.id);
    markDead(w, m.id);
    expect(w.deathQueue).toEqual([m.id]);
  });

  it('markDead on an unknown id is a no-op', () => {
    const w = createWorld();
    expect(() => markDead(w, 99999)).not.toThrow();
    expect(w.deathQueue).toEqual([]);
  });

  it('runTick drains the queue and removes the entity from the world', () => {
    const w = createWorld();
    const m = spawnUnit(w, 'marine', 'player', cellToPx(5, 5));
    markDead(w, m.id);
    runTickStub(w);
    expect(w.entities.has(m.id)).toBe(false);
    expect(w.deathQueue).toEqual([]);
  });

  it('combat-killed entities are removed by end-of-tick via the deathQueue', () => {
    const w = createWorld();
    // Sandwich a 1-HP enemy between two close player marines so combat kills it.
    const enemy = spawnUnit(w, 'marine', 'enemy', cellToPx(10, 10));
    enemy.hp = 1;
    spawnUnit(w, 'marine', 'player', cellToPx(10, 11));
    spawnUnit(w, 'marine', 'player', cellToPx(11, 10));

    // Drive combat ticks until the enemy is dead. Bound the loop so a bug
    // doesn't hang the test.
    let killed = false;
    for (let t = 0; t < 200; t++) {
      runTickStub(w);
      if (!w.entities.has(enemy.id)) {
        killed = true;
        break;
      }
    }
    expect(killed).toBe(true);
    expect(w.deathQueue).toEqual([]);
  });
});
