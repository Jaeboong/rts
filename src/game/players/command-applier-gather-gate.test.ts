import { describe, expect, it, vi } from 'vitest';

import { spawnBuilding, spawnMineralNode, spawnUnit } from '../entities';
import { cellToPx, createWorld } from '../world';

import { applyAICommand } from './command-applier';

// Phase 68-D Item 1: distance gate on `gather` AICommand. Reject when the
// target node is more than 30 cells (Manhattan) from any of the issuing
// team's commandCenters. Lifted into its own file so command-applier.test.ts
// stays under the 500-line ceiling.

describe('Phase 68-D Item 1: gather distance gate', () => {
  it('accepts a gather command when the node is within 30 cells of an own CC', () => {
    const w = createWorld();
    // CC TL (10,10), node TL (35,15). Manhattan = |35-10|+|15-10| = 25+5 = 30
    // — exactly the boundary. Must be accepted.
    spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    const node = spawnMineralNode(w, 35, 15, 1500);
    const depot = spawnBuilding(w, 'supplyDepot', 'player', 35, 15);
    node.depotId = depot.id;
    depot.mineralNodeId = node.id;
    const worker = spawnUnit(w, 'worker', 'player', cellToPx(20, 5));
    const ok = applyAICommand(w, 'player', {
      type: 'gather',
      unitIds: [worker.id],
      nodeId: node.id,
    });
    expect(ok.ok).toBe(true);
  });

  it('accepts a gather command at 25 cells', () => {
    const w = createWorld();
    spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // Manhattan 25+0=25 — well inside the gate.
    const node = spawnMineralNode(w, 35, 10, 1500);
    const depot = spawnBuilding(w, 'supplyDepot', 'player', 35, 10);
    node.depotId = depot.id;
    depot.mineralNodeId = node.id;
    const worker = spawnUnit(w, 'worker', 'player', cellToPx(5, 5));
    const ok = applyAICommand(w, 'player', {
      type: 'gather',
      unitIds: [worker.id],
      nodeId: node.id,
    });
    expect(ok.ok).toBe(true);
  });

  it('rejects a gather command at 35 cells with a documented reason', () => {
    const w = createWorld();
    spawnBuilding(w, 'commandCenter', 'player', 10, 10);
    // Manhattan 35+0=35 — past the 30-cell gate.
    const node = spawnMineralNode(w, 45, 10, 1500);
    const depot = spawnBuilding(w, 'supplyDepot', 'player', 45, 10);
    node.depotId = depot.id;
    depot.mineralNodeId = node.id;
    const worker = spawnUnit(w, 'worker', 'player', cellToPx(15, 5));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = applyAICommand(w, 'player', {
      type: 'gather',
      unitIds: [worker.id],
      nodeId: node.id,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toContain(`gather node #${node.id}`);
      expect(r.reason).toContain('cells from nearest CC');
      expect(r.reason).toContain('beyond');
      expect(r.reason).toContain('30-cell economic range');
    }
    warn.mockRestore();
  });

  it('rejects when no own commandCenter exists', () => {
    const w = createWorld();
    const node = spawnMineralNode(w, 30, 30, 1500);
    const depot = spawnBuilding(w, 'supplyDepot', 'player', 30, 30);
    node.depotId = depot.id;
    depot.mineralNodeId = node.id;
    const worker = spawnUnit(w, 'worker', 'player', cellToPx(20, 20));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = applyAICommand(w, 'player', {
      type: 'gather',
      unitIds: [worker.id],
      nodeId: node.id,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('no own commandCenter');
    warn.mockRestore();
  });

  it('does not count an under-construction CC toward economic range', () => {
    const w = createWorld();
    // Under-construction CC adjacent to the node should NOT anchor range.
    spawnBuilding(w, 'commandCenter', 'player', 25, 25, false); // underConstruction=true
    const node = spawnMineralNode(w, 30, 30, 1500);
    const depot = spawnBuilding(w, 'supplyDepot', 'player', 30, 30);
    node.depotId = depot.id;
    depot.mineralNodeId = node.id;
    const worker = spawnUnit(w, 'worker', 'player', cellToPx(20, 20));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = applyAICommand(w, 'player', {
      type: 'gather',
      unitIds: [worker.id],
      nodeId: node.id,
    });
    expect(r.ok).toBe(false);
    warn.mockRestore();
  });
});
