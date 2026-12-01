import type { EditorMapJson } from '../editor/editor-io';
import type { World } from '../game/world';
import { GRID_H, GRID_W } from '../types';

import { markerKindFor, type MapMarker, type MapPreview } from './map-thumbnail';

// Editor entities store the top-left cell; nudge bases to their centre so the
// marker sits where the command center actually is.
const CC_HALF = 7;

export function previewFromEditorMap(map: EditorMapJson): MapPreview {
  const markers: MapMarker[] = [];
  for (const e of map.entities) {
    const kind = markerKindFor(e.kind, e.team);
    if (kind === null) continue;
    const offset = e.kind === 'commandCenter' ? CC_HALF : 0;
    markers.push({ kind, cellX: e.cellX + offset, cellY: e.cellY + offset });
  }
  return { gridW: map.gridW, gridH: map.gridH, tiles: map.tiles, markers };
}

export function previewFromWorld(world: World): MapPreview {
  const markers: MapMarker[] = [];
  for (const e of world.entities.values()) {
    const kind = markerKindFor(e.kind, e.team);
    if (kind === null || e.cellX === undefined || e.cellY === undefined) continue;
    markers.push({
      kind,
      cellX: e.cellX + (e.sizeW ?? 1) / 2,
      cellY: e.cellY + (e.sizeH ?? 1) / 2,
    });
  }
  return { gridW: GRID_W, gridH: GRID_H, tiles: world.tiles.slice(), markers };
}
