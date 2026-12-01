import { cellCenterPx, centerCell, chebyshev, type Cell } from '../prompts/geometry';
import type { Squad } from '../prompts/squads';
import type { AICommand, GameView } from '../types';

import { asCellPair, asInt, commandList, extractJson, isRecord } from './json-extract';
import type { ParsedReply } from './production-parser';

const HARASS_RETREAT_HP_PCT = 0.4;

// Expands squad-level orders into attackMove commands. Squad labels resolve
// against the membership snapshot taken when the prompt was built; units that
// died since are dropped using the latest view.
export function parseCombatReply(
  raw: string,
  view: GameView,
  squads: readonly Squad[],
): ParsedReply {
  const json = extractJson(raw);
  if (!json.ok) return { commands: [], feedback: [json.reason], parseError: json.reason };
  const items = commandList(json.value);
  if (items === null) {
    const reason = 'reply must be a JSON array of squad orders';
    return { commands: [], feedback: [reason], parseError: reason };
  }
  const alive = new Set<number>();
  for (const e of view.myEntities) alive.add(e.id);
  const commands: AICommand[] = [];
  const feedback: string[] = [];
  for (const item of items) {
    const out = toCommand(item, view, squads, alive);
    if (typeof out === 'string') feedback.push(out);
    else if (out !== null) commands.push(out);
  }
  return { commands, feedback };
}

function findSquad(squads: readonly Squad[], label: unknown): Squad | null {
  if (typeof label !== 'string') return null;
  return (
    squads.find((s) => s.label === label) ??
    squads.find((s) => s.label.toLowerCase() === label.toLowerCase()) ??
    null
  );
}

function toCommand(
  item: unknown,
  view: GameView,
  squads: readonly Squad[],
  alive: ReadonlySet<number>,
): AICommand | string | null {
  if (!isRecord(item)) return 'an order was not an object';
  const squad = findSquad(squads, item.squad);
  if (squad === null) {
    return `squad ${JSON.stringify(item.squad ?? null)} does not exist; use a label from My squads`;
  }
  const dest = resolveDestination(item.to, view, squads);
  if (typeof dest === 'string') return `squad ${squad.label}: ${dest}`;

  let ids = squad.unitIds.filter((id) => alive.has(id));
  if (typeof item.kind === 'string') {
    const kind = item.kind;
    ids = ids.filter((id) => squad.kindById.get(id) === kind);
    if (ids.length === 0) return `squad ${squad.label}: has no ${kind}`;
  }
  const count = asInt(item.count);
  if (count !== null && count > 0) ids = ids.slice(0, count);
  if (ids.length === 0) return null;

  const cellPx = view.mapInfo.cellPx;
  const cmd: AICommand = {
    type: 'attackMove',
    unitIds: ids,
    target: cellCenterPx(dest, cellPx),
  };
  if (item.harass !== true) return cmd;
  const home = nearestOwnCC(view, squad.center);
  if (home === null) return cmd;
  return {
    ...cmd,
    retreat: { hpPct: HARASS_RETREAT_HP_PCT, pos: cellCenterPx(home, cellPx) },
  };
}

function resolveDestination(
  to: unknown,
  view: GameView,
  squads: readonly Squad[],
): Cell | string {
  const other = findSquad(squads, to);
  if (other !== null) return other.center;
  const cell = asCellPair(to);
  if (cell === null) return '"to" must be [cellX, cellY] or another squad label';
  if (
    cell.cellX < 0 ||
    cell.cellY < 0 ||
    cell.cellX >= view.mapInfo.w ||
    cell.cellY >= view.mapInfo.h
  ) {
    return `cell [${cell.cellX},${cell.cellY}] is outside the ${view.mapInfo.w}x${view.mapInfo.h} map`;
  }
  return cell;
}

function nearestOwnCC(view: GameView, from: Cell): Cell | null {
  let best: Cell | null = null;
  let bestDist = Infinity;
  for (const e of view.myEntities) {
    if (e.kind !== 'commandCenter') continue;
    const c = centerCell(e, view.mapInfo.cellPx);
    const d = chebyshev(c, from);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}
