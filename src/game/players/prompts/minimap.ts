import type { GameView, ViewEntity } from '../types';

export const MINIMAP_COLS = 32;
export const MINIMAP_ROWS = 16;

const RESOURCE_KINDS: ReadonlySet<string> = new Set(['mineralNode', 'gasGeyser']);

/**
 * Render a downsampled MINIMAP_COLS × MINIMAP_ROWS character grid of the
 * world. Legend: M=mine, E=enemy, R=resource, .=empty. Priority on cell
 * collision: enemy > my > resource (most actionable wins). Used by both the
 * Combat and Commander prompts; extracted here so neither has to maintain a
 * private copy.
 */
export function renderMinimap(view: GameView): readonly string[] {
  const cols = MINIMAP_COLS;
  const rows = MINIMAP_ROWS;
  const cellPx = view.mapInfo.cellPx;
  const mapW = view.mapInfo.w;
  const mapH = view.mapInfo.h;
  const grid: string[][] = [];
  for (let r = 0; r < rows; r++) {
    grid.push(new Array<string>(cols).fill('.'));
  }
  const place = (e: ViewEntity, ch: string, priority: number): void => {
    const cellX = e.cellX ?? Math.floor(e.pos.x / cellPx);
    const cellY = e.cellY ?? Math.floor(e.pos.y / cellPx);
    if (cellX < 0 || cellY < 0 || cellX >= mapW || cellY >= mapH) return;
    const col = Math.min(cols - 1, Math.floor((cellX * cols) / mapW));
    const row = Math.min(rows - 1, Math.floor((cellY * rows) / mapH));
    const existing = grid[row][col];
    const existingPriority = priorityOf(existing);
    if (priority >= existingPriority) grid[row][col] = ch;
  };
  for (const e of sortById(view.visibleResources)) {
    if (RESOURCE_KINDS.has(e.kind)) place(e, 'R', 1);
  }
  for (const e of sortById(view.myEntities)) place(e, 'M', 2);
  for (const e of sortById(view.visibleEnemies)) place(e, 'E', 3);
  return grid.map((row) => row.join(''));
}

export function priorityOf(ch: string): number {
  switch (ch) {
    case 'E':
      return 3;
    case 'M':
      return 2;
    case 'R':
      return 1;
    default:
      return 0;
  }
}

function sortById(entities: readonly ViewEntity[]): ViewEntity[] {
  return [...entities].sort((a, b) => a.id - b.id);
}
