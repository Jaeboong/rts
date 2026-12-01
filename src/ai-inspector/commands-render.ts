import type { AICommand, CommandResult, LLMExchange } from '../game/players/types';

const RING_DISPLAY_CAP = 50;

export interface CommandsPanelHandle {
  readonly directiveBody: HTMLElement;
  commandMap: Map<number, HTMLElement>;
}

export function renderCommandsInto(
  handle: CommandsPanelHandle,
  ex: LLMExchange,
  cmds: readonly AICommand[],
  results: readonly CommandResult[] | undefined,
): void {
  const body = handle.directiveBody;
  const existing = handle.commandMap.get(ex.tickAtRequest);
  const node = buildCommandsNode(ex, cmds, results);
  if (existing !== undefined) existing.replaceWith(node);
  else body.insertBefore(node, body.firstChild);
  handle.commandMap.set(ex.tickAtRequest, node);
  while (body.children.length > RING_DISPLAY_CAP) {
    const last = body.lastElementChild;
    if (last === null) break;
    const tickAttr = last.getAttribute('data-tick');
    if (tickAttr !== null) {
      const tick = Number(tickAttr);
      if (Number.isFinite(tick)) handle.commandMap.delete(tick);
    }
    last.remove();
  }
}

export function tryParseCommands(raw: string | null): AICommand[] | undefined {
  if (raw === null || raw.length === 0) return undefined;
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  if (cleaned.length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed as AICommand[];
    return undefined;
  } catch {
    return undefined;
  }
}

function buildCommandsNode(
  ex: LLMExchange,
  cmds: readonly AICommand[],
  results: readonly CommandResult[] | undefined,
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'commands';
  wrap.dataset.tick = String(ex.tickAtRequest);

  const meta = document.createElement('div');
  meta.className = 'commands-meta';
  const tickEl = document.createElement('span');
  tickEl.textContent = `tick ${ex.tickAtRequest}`;
  meta.appendChild(tickEl);
  const countEl = document.createElement('span');
  const okCount = results?.filter((r) => r.ok).length;
  const totalCount = cmds.length;
  countEl.textContent =
    okCount === undefined ? `${totalCount} cmds` : `${okCount}/${totalCount} ok`;
  meta.appendChild(countEl);
  wrap.appendChild(meta);

  const list = document.createElement('ol');
  list.className = 'commands-list';
  for (let i = 0; i < cmds.length; i++) {
    const item = document.createElement('li');
    const result = results?.[i];
    if (result === undefined) {
      item.dataset.status = 'pending';
      item.textContent = describeCommand(cmds[i]);
    } else if (result.ok) {
      item.dataset.status = 'ok';
      item.textContent = `✓ ${describeCommand(cmds[i])}`;
    } else {
      item.dataset.status = 'reject';
      item.textContent = `✗ ${describeCommand(cmds[i])} — ${result.reason ?? 'rejected'}`;
    }
    list.appendChild(item);
  }
  wrap.appendChild(list);
  return wrap;
}

// Replies are shown as the model wrote them. Agents now reply with intent-level
// shapes (unit counts, node ids, squad orders) that lack the engine fields the
// formatter below reads, so anything that is not a full engine command is
// printed verbatim.
const ENGINE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  gather: ['unitIds', 'nodeId'],
  build: ['workerId', 'cellX', 'cellY'],
  produce: ['buildingId', 'unit'],
  setRally: ['buildingId', 'pos'],
  cancel: ['entityId'],
  move: ['unitIds', 'target'],
  attack: ['unitIds', 'targetId'],
  attackMove: ['unitIds', 'target'],
};

function isEngineCommand(cmd: unknown): boolean {
  if (typeof cmd !== 'object' || cmd === null) return false;
  const type: unknown = Reflect.get(cmd, 'type');
  if (typeof type !== 'string') return false;
  const fields = ENGINE_FIELDS[type];
  return fields !== undefined && fields.every((f) => Reflect.get(cmd, f) !== undefined);
}

function describeCommand(cmd: AICommand): string {
  if (!isEngineCommand(cmd)) return JSON.stringify(cmd);
  switch (cmd.type) {
    case 'gather':
      return `gather([${cmd.unitIds.join(',')}] → ${cmd.nodeId})`;
    case 'build':
      return `build(${cmd.workerId} → ${cmd.building} @ ${cmd.cellX},${cmd.cellY})`;
    case 'produce':
      return `produce(${cmd.buildingId} → ${cmd.unit})`;
    case 'setRally':
      return `setRally(${cmd.buildingId} → ${cmd.pos.x},${cmd.pos.y})`;
    case 'cancel':
      return `cancel(${cmd.entityId})`;
    case 'move':
      return `move([${cmd.unitIds.join(',')}] → ${cmd.target.x},${cmd.target.y})`;
    case 'attack':
      return `attack([${cmd.unitIds.join(',')}] → ${cmd.targetId})`;
    case 'attackMove':
      return `attackMove([${cmd.unitIds.join(',')}] → ${cmd.target.x},${cmd.target.y})`;
    default:
      return JSON.stringify(cmd);
  }
}
