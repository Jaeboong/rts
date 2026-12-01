import { CELL, GRID_H, GRID_W, type Entity, type Team } from '../../types';
import { canPlace } from '../commands';
import { incomePerMin } from '../income-tracker';
import { inBounds, type World } from '../world';

import type { BuildViewOpts, GameView, ViewEntity } from './types';

const RESOURCE_KINDS = new Set(['mineralNode', 'gasGeyser']);

export function buildView(
  world: World,
  team: Team,
  opts: BuildViewOpts = {},
): GameView {
  const fog = opts.fog ?? false;
  const myEntities: ViewEntity[] = [];
  const visibleEnemies: ViewEntity[] = [];
  const visibleResources: ViewEntity[] = [];

  for (const e of world.entities.values()) {
    if (e.dead) continue;
    const ve = sanitize(e);
    if (e.team === team) {
      myEntities.push(ve);
      continue;
    }
    if (RESOURCE_KINDS.has(e.kind) || e.team === 'neutral') {
      // TODO(phase-fog): when fog=true, filter resources outside any owned sightRange.
      visibleResources.push(ve);
      continue;
    }
    // Hostile (any non-neutral team that isn't ours).
    // TODO(phase-fog): when fog=true, filter enemies outside any owned sightRange.
    visibleEnemies.push(ve);
  }

  // Suppress unused-var lint until fog filtering ships.
  void fog;

  return {
    tick: world.tickCount,
    resources: {
      minerals: world.resources[team] ?? 0,
      gas: world.gas[team] ?? 0,
    },
    myEntities,
    visibleEnemies,
    visibleResources,
    mapInfo: { w: GRID_W, h: GRID_H, cellPx: CELL },
    income: {
      minerals: incomePerMin(world.incomeTracker, team, 'minerals'),
      gas: incomePerMin(world.incomeTracker, team, 'gas'),
    },
    isFootprintFree: (cellX, cellY, w, h) =>
      inBounds(cellX, cellY) &&
      inBounds(cellX + w - 1, cellY + h - 1) &&
      canPlace(world, cellX, cellY, w, h),
  };
}

function sanitize(e: Entity): ViewEntity {
  const head = e.productionQueue?.[0];
  const cmd = e.command;
  const target =
    cmd && (cmd.type === 'move' || cmd.type === 'attackMove')
      ? { x: cmd.target.x, y: cmd.target.y }
      : undefined;
  return {
    id: e.id,
    kind: e.kind,
    team: e.team,
    pos: { x: e.pos.x, y: e.pos.y },
    hp: e.hp,
    maxHp: e.hpMax,
    cellX: e.cellX,
    cellY: e.cellY,
    underConstruction: e.underConstruction,
    commandType: cmd?.type,
    lastDamageBy: e.lastDamageBy,
    queueLength: e.productionQueue?.length,
    producing: head?.produces,
    producingRemainingSec: head?.remainingSeconds,
    rally: e.rallyPoint ? { x: e.rallyPoint.x, y: e.rallyPoint.y } : undefined,
    commandTarget: target,
    remaining: e.remaining,
  };
}
