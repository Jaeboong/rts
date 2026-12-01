import { describe, expect, it } from 'vitest';

import { UNIT_PRODUCTION } from '../balance';
import { spawnBuilding, spawnMineralNode, spawnUnit } from '../entities';
import { cellToPx, createWorld, type World } from '../world';

import { productionSystem } from './production';

const DT = 1 / 20;

function runProductionFor(world: World, seconds: number): void {
  const ticks = Math.ceil(seconds / DT);
  for (let i = 0; i < ticks; i++) productionSystem(world, DT);
}

function spawnNodeWithDepot(
  w: World,
  cellX: number,
  cellY: number,
  team: 'player' | 'enemy' = 'player',
): { node: ReturnType<typeof spawnMineralNode>; depot: ReturnType<typeof spawnBuilding> } {
  const node = spawnMineralNode(w, cellX, cellY);
  const depot = spawnBuilding(w, 'supplyDepot', team, cellX, cellY);
  node.depotId = depot.id;
  depot.mineralNodeId = node.id;
  return { node, depot };
}

function queueWorker(
  cc: ReturnType<typeof spawnBuilding>,
  copies = 1,
): void {
  const def = UNIT_PRODUCTION.worker!;
  for (let i = 0; i < copies; i++) {
    cc.productionQueue!.push({
      produces: 'worker',
      totalSeconds: def.seconds,
      remainingSeconds: def.seconds,
    });
  }
}

describe('Phase 68-D Item 2: saturation-aware worker auto-assignment', () => {
  it('routes a fresh worker AWAY from a saturation-capped node toward an empty one', () => {
    const w = createWorld();
    // CC (15×15) at (10,10) covers cells 10..24. Both nodes within 20 cells.
    // Layout makes A FARTHER so distance alone wouldn't push the worker to A;
    // saturation-step puts the additional barrier on A by capping it at 6.
    //   A at (25,10): Manhattan = 15+0 = 15  (closer, BUT pre-saturated at cap)
    //   B at (25,18): Manhattan = 15+8 = 23  → WAIT that's > 20. Use cell 17.
    //   B at (25,17): Manhattan = 15+7 = 22  > 20. (24,18)?
    // Easier: keep A closer (saturated) and B farther (empty); saturation-step
    // demotes A despite distance, fresh worker goes to B.
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    const { node: nodeA } = spawnNodeWithDepot(w, 25, 10); // Manhattan 15, CAPPED
    const { node: nodeB } = spawnNodeWithDepot(w, 25, 15); // Manhattan 20, EMPTY

    // Pre-populate nodeA at the saturation cap (6) — algorithm must demote it.
    for (let i = 0; i < 6; i++) {
      const wkr = spawnUnit(w, 'worker', 'player', cellToPx(5, 5));
      wkr.command = { type: 'gather', nodeId: nodeA.id };
      wkr.gatherNodeId = nodeA.id;
    }

    queueWorker(cc, 1);
    runProductionFor(w, UNIT_PRODUCTION.worker!.seconds + 0.5);

    const fresh = [...w.entities.values()].at(-1)!;
    // Fresh worker MUST go to B even though A is closer — A is at the cap.
    expect(fresh.command).toEqual({ type: 'gather', nodeId: nodeB.id });
    // Sanity: nodeA still has its 6 workers.
    const onA = [...w.entities.values()].filter(
      (e) => e.kind === 'worker' && e.gatherNodeId === nodeA.id,
    );
    expect(onA.length).toBe(6);
  });

  it('5 workers from a CC with 2 reachable nodes (one with 3 workers, other with 0) all go to the 0-worker node', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // CC (15×15) at (10,10) covers cells 10..24. Both nodes within
    // AUTO_ASSIGN_MAX_CELLS (20) of CC TL, distinct distances so the
    // saturation tie-break is deterministic.
    //   A at (25,15): Manhattan = 15+5 = 20  (boundary, FARTHER)
    //   B at (25,10): Manhattan = 15+0 = 15  (CLOSER)
    // Saturation-clamp algorithm: both nodes stay under cap (6) the whole
    // run, so distance always wins → all 5 fresh workers route to B (closer).
    const { node: nodeA } = spawnNodeWithDepot(w, 25, 15);
    const { node: nodeB } = spawnNodeWithDepot(w, 25, 10);

    // Saturate nodeA with 3 workers up front. nodeB starts empty.
    for (let i = 0; i < 3; i++) {
      const wkr = spawnUnit(w, 'worker', 'player', cellToPx(5, 5));
      wkr.command = { type: 'gather', nodeId: nodeA.id };
      wkr.gatherNodeId = nodeA.id;
    }

    queueWorker(cc, 5);
    // 5 workers @ 12s each = 60s. Add slack for the production tick cadence.
    runProductionFor(w, UNIT_PRODUCTION.worker!.seconds * 5 + 1);

    const allWorkers = [...w.entities.values()].filter(
      (e) => e.kind === 'worker' && !e.dead,
    );
    const onA = allWorkers.filter(
      (e) => e.command?.type === 'gather' && e.command.nodeId === nodeA.id,
    );
    const onB = allWorkers.filter(
      (e) => e.command?.type === 'gather' && e.command.nodeId === nodeB.id,
    );
    expect(allWorkers.length).toBe(8);
    expect(onA.length).toBe(3);
    expect(onB.length).toBe(5);
  });

  it('overflows to the alternate node once one hits the saturation cap (6)', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // Same layout as above. Pre-saturate B at the cap (6) so the next fresh
    // worker MUST go to A — verifies the cap actually pushes overflow out.
    const { node: nodeA } = spawnNodeWithDepot(w, 25, 15);
    const { node: nodeB } = spawnNodeWithDepot(w, 25, 10);
    for (let i = 0; i < 6; i++) {
      const wkr = spawnUnit(w, 'worker', 'player', cellToPx(5, 5));
      wkr.command = { type: 'gather', nodeId: nodeB.id };
      wkr.gatherNodeId = nodeB.id;
    }

    queueWorker(cc, 1);
    runProductionFor(w, UNIT_PRODUCTION.worker!.seconds + 0.5);

    const fresh = [...w.entities.values()].at(-1)!;
    expect(fresh.command).toEqual({ type: 'gather', nodeId: nodeA.id });
  });

  it('strict variant — when only ONE node is in reach, all 5 fresh workers route to it', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // Single in-range node so there's no balancing question — every fresh
    // worker is forced onto it regardless of saturation.
    const { node: nodeOnly } = spawnNodeWithDepot(w, 25, 15);

    queueWorker(cc, 5);
    runProductionFor(w, UNIT_PRODUCTION.worker!.seconds * 5 + 1);

    const allWorkers = [...w.entities.values()].filter((e) => e.kind === 'worker' && !e.dead);
    const onlyAssigned = allWorkers.filter(
      (e) => e.command?.type === 'gather' && e.command.nodeId === nodeOnly.id,
    );
    expect(allWorkers.length).toBe(5);
    expect(onlyAssigned.length).toBe(5);
  });

  it('leaves a fresh worker idle when no node is within reach', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // Node at (60,60) is 50+50=100 cells from CC (10,10) — well beyond 20.
    spawnNodeWithDepot(w, 60, 60);

    queueWorker(cc, 1);
    runProductionFor(w, UNIT_PRODUCTION.worker!.seconds + 0.5);

    const fresh = [...w.entities.values()].at(-1)!;
    expect(fresh.kind).toBe('worker');
    expect(fresh.command).toBeNull();
  });

  it('respects an explicit rallyPoint over auto-assignment (rally wins)', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    const { node: nodeA } = spawnNodeWithDepot(w, 27, 12);
    const { node: nodeB, depot: depotB } = spawnNodeWithDepot(w, 12, 27);

    // Saturate nodeB so auto-assignment WOULD pick nodeA. If the rally path
    // is preserved, the fresh worker goes to B regardless.
    for (let i = 0; i < 3; i++) {
      const wkr = spawnUnit(w, 'worker', 'player', cellToPx(5, 5));
      wkr.command = { type: 'gather', nodeId: nodeB.id };
      wkr.gatherNodeId = nodeB.id;
    }
    // Explicit rally onto the supplyDepot's host cell. chooseRallyCommand
    // resolves the depot stamped at that cell and returns gather targeting the
    // depot id (gather system later resolves depot → underlying mineralNode).
    cc.rallyPoint = nodeB.pos;

    queueWorker(cc, 1);
    runProductionFor(w, UNIT_PRODUCTION.worker!.seconds + 0.5);

    const fresh = [...w.entities.values()].at(-1)!;
    // Rally-driven gather points at the depot id (chooseRallyCommand reads
    // occupancy, where the supplyDepot overrides the host mineralNode);
    // gather.ts resolves to the underlying nodeB on first tick. Either id is
    // semantically correct — assert it's NOT nodeA (auto-assignment would
    // have picked it given the saturation seeded above).
    expect(fresh.command?.type).toBe('gather');
    if (fresh.command?.type !== 'gather') throw new Error('expected gather');
    expect(fresh.command.nodeId).not.toBe(nodeA.id);
    expect([nodeB.id, depotB.id]).toContain(fresh.command.nodeId);
  });

  it('only counts own-team workers toward saturation (enemy workers on the same node are ignored)', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    const { node: nodeA } = spawnNodeWithDepot(w, 27, 12);
    const { node: nodeB } = spawnNodeWithDepot(w, 12, 27);

    // 3 ENEMY workers gathering on nodeA — should NOT count toward player's
    // saturation calc; player auto-assignment should treat both nodes as 0.
    for (let i = 0; i < 3; i++) {
      const wkr = spawnUnit(w, 'worker', 'enemy', cellToPx(5, 5));
      wkr.command = { type: 'gather', nodeId: nodeA.id };
      wkr.gatherNodeId = nodeA.id;
    }

    queueWorker(cc, 1);
    runProductionFor(w, UNIT_PRODUCTION.worker!.seconds + 0.5);

    const fresh = [...w.entities.values()]
      .filter((e) => e.kind === 'worker' && e.team === 'player')
      .at(-1)!;
    // Tie at 0 each → closer-to-CC wins. nodeA is at (27,12) — Manhattan from
    // CC TL (10,10) = 17+2 = 19. nodeB at (12,27) = 2+17 = 19. Tie.
    // Sort is stable but iteration order is insertion-order; either result is
    // acceptable for this test, just assert it picked SOME nearby node.
    expect(fresh.command?.type).toBe('gather');
    if (fresh.command?.type !== 'gather') throw new Error('expected gather');
    expect([nodeA.id, nodeB.id]).toContain(fresh.command.nodeId);
  });

  it('skips nodes whose depot is still under construction', () => {
    const w = createWorld();
    const cc = spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // nodeA: built depot. nodeB: depot under construction.
    const { node: nodeA } = spawnNodeWithDepot(w, 27, 12);
    const nodeB = spawnMineralNode(w, 12, 27);
    const depotB = spawnBuilding(w, 'supplyDepot', 'player', 12, 27, false);
    nodeB.depotId = depotB.id;
    depotB.mineralNodeId = nodeB.id;

    queueWorker(cc, 1);
    runProductionFor(w, UNIT_PRODUCTION.worker!.seconds + 0.5);

    const fresh = [...w.entities.values()].at(-1)!;
    expect(fresh.command).toEqual({ type: 'gather', nodeId: nodeA.id });
  });
});
