// Modal overlay shown at game start until the user picks an enemy AI.
// Phase 53 extension: also picks a map (default preset or saved JSON in
// public/maps/). Click on a map row sets hud.selectedMap; click on an AI
// button triggers backend start (LLM kinds) or immediate swap (scripted).

import {
  DEFAULT_MAP_KEY,
  type EnemyKindButton,
  type HUDState,
  type Rect,
} from './ui';

const PANEL_W = 520;
const TITLE_FONT = 'bold 22px ui-monospace, monospace';
const SUBTITLE_FONT = '13px ui-monospace, monospace';
const LABEL_FONT = 'bold 13px ui-monospace, monospace';
const MAP_FONT = '12px ui-monospace, monospace';
const BTN_FONT = 'bold 18px ui-monospace, monospace';
const DESC_FONT = '11px ui-monospace, monospace';

const TOP_PAD = 16;
const TITLE_H = 30;
const SUBTITLE_H = 22;
const SECTION_GAP = 12;
const LABEL_H = 18;
const LABEL_GAP = 4;
const MAP_ROW_H = 28;
const MAP_ROW_GAP = 4;
const MAP_ROW_W = 440;
const AI_BTN_W = 440;
const AI_BTN_H = 56;
const AI_BTN_GAP = 12;
const STATUS_H = 28;
const BOTTOM_PAD = 16;
// Hard cap so a user with many saved maps doesn't grow the panel past the
// viewport. Default row + (MAX-1) saved rows = MAX visible total.
const MAX_MAP_ROWS = 6;

const KIND_BTN_ORDER: readonly EnemyKindButton[] = ['claude', 'codex', 'scripted'];
const KIND_LABEL: Record<EnemyKindButton, string> = {
  claude: 'Claude',
  codex: 'Codex',
  scripted: 'Scripted AI',
};
const KIND_DESC: Record<EnemyKindButton, string> = {
  claude: 'Anthropic Sonnet 4.6 — careful, deliberative',
  codex: 'OpenAI GPT-5.5 — fast, action-first',
  scripted: 'Deterministic, offline — no LLM',
};
// Per Phase 45 spec: claude=orange, codex=black, scripted=gray.
const KIND_COLOR: Record<EnemyKindButton, string> = {
  claude: '#ff8800',
  codex: '#1a1a1a',
  scripted: '#6a7280',
};

export type OverlayHit =
  | { readonly type: 'ai'; readonly kind: EnemyKindButton }
  | { readonly type: 'map'; readonly name: string };

interface MapRowEntry {
  readonly name: string;
  readonly label: string;
}

interface Layout {
  readonly panel: Rect;
  readonly rows: readonly (MapRowEntry & { readonly rect: Rect })[];
  readonly buttons: readonly { readonly kind: EnemyKindButton; readonly rect: Rect }[];
  readonly mapLabelY: number;
  readonly aiLabelY: number;
  readonly statusY: number;
}

export function isEnemySelectOverlayActive(hud: HUDState | undefined): boolean {
  // Active until handler.ts flips enemyOverlayDismissed on first AI button
  // click. Map clicks update selection but do NOT dismiss.
  return hud?.enemyOverlayDismissed !== true;
}

function mapRowEntries(hud: HUDState | undefined): readonly MapRowEntry[] {
  const saved = hud?.mapList ?? [];
  // Reserve one slot for the default preset row.
  const visible = saved.slice(0, MAX_MAP_ROWS - 1);
  return [
    { name: DEFAULT_MAP_KEY, label: 'Default (expansion-front preset)' },
    ...visible.map((n) => ({ name: n, label: n })),
  ];
}

function panelHeight(rowCount: number): number {
  return (
    TOP_PAD +
    TITLE_H +
    SUBTITLE_H +
    SECTION_GAP +
    LABEL_H +
    LABEL_GAP +
    (rowCount * MAP_ROW_H + Math.max(0, rowCount - 1) * MAP_ROW_GAP) +
    SECTION_GAP +
    LABEL_H +
    LABEL_GAP +
    (3 * AI_BTN_H + 2 * AI_BTN_GAP) +
    SECTION_GAP +
    STATUS_H +
    BOTTOM_PAD
  );
}

function computeLayout(viewW: number, viewH: number, hud: HUDState | undefined): Layout {
  const entries = mapRowEntries(hud);
  const h = panelHeight(entries.length);
  const panel: Rect = {
    x: Math.floor((viewW - PANEL_W) / 2),
    y: Math.floor((viewH - h) / 2),
    w: PANEL_W,
    h,
  };
  let cursorY = panel.y + TOP_PAD + TITLE_H + SUBTITLE_H + SECTION_GAP;
  const mapLabelY = cursorY;
  cursorY += LABEL_H + LABEL_GAP;
  const rowX = panel.x + Math.floor((PANEL_W - MAP_ROW_W) / 2);
  const rows = entries.map((e, i) => ({
    name: e.name,
    label: e.label,
    rect: {
      x: rowX,
      y: cursorY + i * (MAP_ROW_H + MAP_ROW_GAP),
      w: MAP_ROW_W,
      h: MAP_ROW_H,
    },
  }));
  cursorY += entries.length * MAP_ROW_H + Math.max(0, entries.length - 1) * MAP_ROW_GAP;
  cursorY += SECTION_GAP;
  const aiLabelY = cursorY;
  cursorY += LABEL_H + LABEL_GAP;
  const aiX = panel.x + Math.floor((PANEL_W - AI_BTN_W) / 2);
  const buttons = KIND_BTN_ORDER.map((kind, i) => ({
    kind,
    rect: {
      x: aiX,
      y: cursorY + i * (AI_BTN_H + AI_BTN_GAP),
      w: AI_BTN_W,
      h: AI_BTN_H,
    },
  }));
  const statusY = panel.y + panel.h - BOTTOM_PAD - STATUS_H + 4;
  return { panel, rows, buttons, mapLabelY, aiLabelY, statusY };
}

export function findEnemySelectOverlayHit(
  x: number,
  y: number,
  viewW: number,
  viewH: number,
  hud: HUDState | undefined,
): OverlayHit | null {
  const layout = computeLayout(viewW, viewH, hud);
  for (const row of layout.rows) {
    const r = row.rect;
    if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) {
      return { type: 'map', name: row.name };
    }
  }
  for (const btn of layout.buttons) {
    const r = btn.rect;
    if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) {
      return { type: 'ai', kind: btn.kind };
    }
  }
  return null;
}

export function drawEnemySelectOverlay(
  ctx: CanvasRenderingContext2D,
  viewW: number,
  viewH: number,
  hud: HUDState | undefined,
): void {
  // Dim backdrop blocks the world visually so the choice feels modal.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
  ctx.fillRect(0, 0, viewW, viewH);

  const layout = computeLayout(viewW, viewH, hud);
  const { panel } = layout;
  ctx.fillStyle = '#1a1a1a';
  ctx.fillRect(panel.x, panel.y, panel.w, panel.h);
  ctx.strokeStyle = '#f0c040';
  ctx.lineWidth = 2;
  ctx.strokeRect(panel.x + 0.5, panel.y + 0.5, panel.w - 1, panel.h - 1);

  ctx.font = TITLE_FONT;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('Select Map & Enemy AI', panel.x + panel.w / 2, panel.y + TOP_PAD);

  ctx.font = SUBTITLE_FONT;
  ctx.fillStyle = '#aaaaaa';
  ctx.fillText(
    'Pick a map, then click an AI to start.',
    panel.x + panel.w / 2,
    panel.y + TOP_PAD + TITLE_H,
  );

  ctx.font = LABEL_FONT;
  ctx.fillStyle = '#dddddd';
  ctx.textAlign = 'left';
  ctx.fillText('Map', panel.x + 40, layout.mapLabelY);

  const selectedMap = hud?.selectedMap ?? DEFAULT_MAP_KEY;
  ctx.font = MAP_FONT;
  for (const row of layout.rows) {
    const isSelected = row.name === selectedMap;
    ctx.fillStyle = isSelected ? '#2c4030' : '#252525';
    ctx.fillRect(row.rect.x, row.rect.y, row.rect.w, row.rect.h);
    ctx.strokeStyle = isSelected ? '#7ed27e' : '#555555';
    ctx.lineWidth = isSelected ? 1.5 : 1;
    ctx.strokeRect(
      row.rect.x + 0.5,
      row.rect.y + 0.5,
      row.rect.w - 1,
      row.rect.h - 1,
    );
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const prefix = isSelected ? '● ' : '○ ';
    ctx.fillText(prefix + row.label, row.rect.x + 12, row.rect.y + row.rect.h / 2);
  }

  ctx.font = LABEL_FONT;
  ctx.fillStyle = '#dddddd';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('Enemy AI', panel.x + 40, layout.aiLabelY);

  const startingKind = hud?.backendStartingKind;
  for (const btn of layout.buttons) {
    const r = btn.rect;
    const kind = btn.kind;
    const isStarting = startingKind === kind;
    const dim = startingKind !== undefined && !isStarting;
    ctx.globalAlpha = dim ? 0.4 : 1;
    ctx.fillStyle = KIND_COLOR[kind];
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = isStarting ? '#f0c040' : '#ffffff';
    ctx.lineWidth = isStarting ? 2.5 : 1.5;
    ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);

    ctx.font = BTN_FONT;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const label = isStarting ? `${KIND_LABEL[kind]}  (starting…)` : KIND_LABEL[kind];
    ctx.fillText(label, r.x + 16, r.y + 20);

    ctx.font = DESC_FONT;
    ctx.fillStyle = '#dddddd';
    ctx.fillText(KIND_DESC[kind], r.x + 16, r.y + 40);
  }
  ctx.globalAlpha = 1;

  if (startingKind !== undefined) {
    ctx.font = DESC_FONT;
    ctx.fillStyle = '#f0c040';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(
      `Starting ${KIND_LABEL[startingKind]} backend… cold start can take 60–90s.`,
      panel.x + panel.w / 2,
      layout.statusY,
    );
  } else if (hud?.backendStartError) {
    ctx.font = DESC_FONT;
    ctx.fillStyle = '#ff6060';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const trimmed =
      hud.backendStartError.length > 80
        ? hud.backendStartError.slice(0, 77) + '…'
        : hud.backendStartError;
    ctx.fillText(`Failed: ${trimmed}`, panel.x + panel.w / 2, layout.statusY);
  }

  // Reset alignment so subsequent renders aren't affected.
  ctx.textAlign = 'start';
  ctx.textBaseline = 'alphabetic';
}
