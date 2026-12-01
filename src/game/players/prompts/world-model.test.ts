import { beforeEach, describe, expect, it } from 'vitest';

import { countKind, groupBases, hostilesNear } from './bases';
import { expansionSites, findBuildSites, unclaimedInReach } from './sites';
import { SquadTracker, buildSquads } from './squads';
import { CELL_PX, building, makeView, probeFor, resetIds, unit } from './test-fixtures';

beforeEach(() => resetIds());

describe('groupBases', () => {
  it('assigns buildings to the nearest CC and labels bases by CC id', () => {
    const cc1 = building('commandCenter', 200, 10);
    const cc2 = building('commandCenter', 20, 10);
    const rax = building('barracks', 185, 30);
    const fac = building('factory', 40, 30);
    const far = building('turret', 120, 200);
    const { bases, loose } = groupBases([cc1, cc2, rax, fac, far], CELL_PX, 'B');
    expect(bases.map((b) => b.label)).toEqual(['B1', 'B2']);
    expect(bases[0].cc.id).toBe(cc1.id);
    expect(countKind(bases[0], 'barracks')).toBe(1);
    expect(countKind(bases[1], 'factory')).toBe(1);
    expect(loose.map((e) => e.id)).toEqual([far.id]);
  });

  it('hostilesNear counts only military inside the radius', () => {
    const center = { cellX: 100, cellY: 100 };
    const hostiles = [unit('marine', 105, 100), unit('worker', 101, 100), unit('tank', 140, 100)];
    expect(hostilesNear(center, hostiles, CELL_PX)).toBe(1);
  });
});

describe('buildSquads', () => {
  it('groups nearby units, separates distant ones, largest first', () => {
    const main = Array.from({ length: 6 }, (_, i) => unit('marine', 100 + i, 100));
    const flank = [unit('tank', 200, 40), unit('tank', 201, 41)];
    const squads = buildSquads([...flank, ...main], [], CELL_PX, 'ABCDEFGH');
    expect(squads.map((s) => s.label)).toEqual(['A', 'B']);
    expect(squads[0].unitIds).toEqual(main.map((u) => u.id));
    expect(squads[1].counts.get('tank')).toBe(2);
  });

  it('reports hp percent, idle count, dominant destination and nearby hostiles', () => {
    const target = { x: 50 * CELL_PX + 8, y: 60 * CELL_PX + 8 };
    const units = [
      unit('marine', 10, 10, { hp: 30, commandType: 'attackMove', commandTarget: target }),
      unit('marine', 11, 10, { commandType: 'attackMove', commandTarget: { x: target.x + 20, y: target.y } }),
      unit('marine', 12, 10),
    ];
    const [squad] = buildSquads(units, [unit('marine', 15, 12)], CELL_PX, 'ABCDEFGH');
    expect(squad.hpPct).toBe(83);
    expect(squad.idle).toBe(1);
    expect(squad.destination).toEqual({ cellX: 51, cellY: 60 });
    expect(squad.hostilesNear).toBe(1);
  });

  it('never returns more than 8 squads', () => {
    const scattered = Array.from({ length: 12 }, (_, i) => unit('marine', 10 + i * 20, 10 + (i % 3) * 60));
    const squads = buildSquads(scattered, [], CELL_PX, 'ABCDEFGH');
    expect(squads.length).toBeLessThanOrEqual(8);
    expect(squads.reduce((n, s) => n + s.unitIds.length, 0)).toBe(12);
  });
});

describe('SquadTracker', () => {
  it('keeps a squad label when the squad moves, shrinks, or a bigger group appears', () => {
    const tracker = new SquadTracker('ABCDEFGH');
    const main = Array.from({ length: 6 }, (_, i) => unit('marine', 100 + i, 100));
    const flank = [unit('tank', 200, 40), unit('tank', 201, 41)];
    const first = buildSquads([...main, ...flank], [], CELL_PX, 'ABCDEFGH', tracker);
    expect(first.map((s) => [s.label, s.unitIds.length])).toEqual([['A', 6], ['B', 2]]);

    const movedFlank = flank.map((u) => ({ ...u, pos: { x: u.pos.x - 800, y: u.pos.y + 400 } }));
    const survivors = main.slice(0, 1);
    const fresh = Array.from({ length: 5 }, (_, i) => unit('marine', 30 + i, 220));
    const second = buildSquads([...survivors, ...movedFlank, ...fresh], [], CELL_PX, 'ABCDEFGH', tracker);
    const byLabel = new Map(second.map((s) => [s.label, s.unitIds]));
    expect(byLabel.get('A')).toEqual(survivors.map((u) => u.id));
    expect(byLabel.get('B')).toEqual(flank.map((u) => u.id));
    expect(byLabel.get('C')).toEqual(fresh.map((u) => u.id));
  });

  it('gives the larger part the old label when a squad splits', () => {
    const tracker = new SquadTracker('ABCDEFGH');
    const all = Array.from({ length: 6 }, (_, i) => unit('marine', 100 + i, 100));
    buildSquads(all, [], CELL_PX, 'ABCDEFGH', tracker);
    const stay = all.slice(0, 4);
    const leave = all.slice(4).map((u) => ({ ...u, pos: { x: u.pos.x + 1600, y: u.pos.y } }));
    const after = buildSquads([...stay, ...leave], [], CELL_PX, 'ABCDEFGH', tracker);
    expect(after.map((s) => [s.label, s.unitIds.length])).toEqual([['A', 4], ['B', 2]]);
  });
});

describe('findBuildSites', () => {
  it('returns nothing without an occupancy probe', () => {
    expect(findBuildSites(makeView(), 'barracks', { cellX: 50, cellY: 50 }, 2)).toEqual([]);
  });

  it('skips blocked ground and keeps picks from overlapping', () => {
    const view = makeView({ isFootprintFree: probeFor([[40, 40, 15, 15]]) });
    const sites = findBuildSites(view, 'barracks', { cellX: 47, cellY: 47 }, 2);
    expect(sites).toHaveLength(2);
    for (const s of sites) {
      const clearOfCC =
        s.cellX + 7 <= 40 || s.cellX >= 55 || s.cellY + 14 <= 40 || s.cellY >= 55;
      expect(clearOfCC).toBe(true);
    }
    const [a, b] = sites;
    expect(Math.abs(a.cellX - b.cellX) >= 7 || Math.abs(a.cellY - b.cellY) >= 14).toBe(true);
  });
});

describe('unclaimedInReach', () => {
  it('lists only unclaimed nodes within gather reach of a finished CC', () => {
    const cc = building('commandCenter', 100, 100);
    const depot = building('supplyDepot', 90, 100);
    const claimed = building('mineralNode', 90, 100, { team: 'neutral' });
    const near = building('mineralNode', 92, 108, { team: 'neutral' });
    const far = building('mineralNode', 30, 30, { team: 'neutral' });
    const view = makeView({
      myEntities: [cc, depot],
      visibleResources: [claimed, near, far],
    });
    const spots = unclaimedInReach(view, 'mineralNode');
    expect(spots.map((s) => s.node.id)).toEqual([near.id]);
    expect(spots[0].ccId).toBe(cc.id);
  });

  it('ignores CCs still under construction', () => {
    const cc = building('commandCenter', 100, 100, { underConstruction: true });
    const geyser = building('gasGeyser', 95, 105, { team: 'neutral' });
    const view = makeView({ myEntities: [cc], visibleResources: [geyser] });
    expect(unclaimedInReach(view, 'gasGeyser')).toEqual([]);
  });
});

describe('expansionSites', () => {
  it('clusters free nodes away from every CC and proposes a CC cell', () => {
    const myCC = building('commandCenter', 200, 10);
    const enemyCC = building('commandCenter', 10, 200, { team: 'player' });
    const home = building('mineralNode', 190, 12, { team: 'neutral' });
    const theirs = building('mineralNode', 22, 205, { team: 'neutral' });
    const open1 = building('mineralNode', 120, 120, { team: 'neutral' });
    const open2 = building('mineralNode', 126, 124, { team: 'neutral' });
    const geyser = building('gasGeyser', 130, 130, { team: 'neutral' });
    const view = makeView({
      myEntities: [myCC],
      visibleEnemies: [enemyCC],
      visibleResources: [home, theirs, open1, open2, geyser],
      isFootprintFree: probeFor([
        [120, 120, 5, 5],
        [126, 124, 5, 5],
        [130, 130, 5, 5],
      ]),
    });
    const sites = expansionSites(view);
    expect(sites).toHaveLength(1);
    expect(sites[0].label).toBe('X1');
    expect(sites[0].nodes).toBe(2);
    expect(sites[0].geysers).toBe(1);
    expect(sites[0].ccCell).not.toBeNull();
    expect(sites[0].enemiesNear).toBe(0);
  });
});
