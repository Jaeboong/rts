import { describe, expect, it } from 'vitest';

import type { EditorMapJson } from '../editor/editor-io';

import { previewFromEditorMap } from './map-preview-source';
import { markerKindFor, terrainRgb } from './map-thumbnail';

describe('map thumbnail', () => {
  it('colours terrain by base class', () => {
    expect(terrainRgb('water-3')).not.toEqual(terrainRgb('grass-2'));
    expect(terrainRgb('grass-1')).toEqual(terrainRgb('grass-5'));
    expect(terrainRgb('wall-2')).not.toEqual(terrainRgb('dirt-2'));
  });

  it('marks bases by team and resources by kind', () => {
    expect(markerKindFor('commandCenter', 'player')).toBe('base-player');
    expect(markerKindFor('commandCenter', 'enemy')).toBe('base-enemy');
    expect(markerKindFor('mineralNode', 'neutral')).toBe('mineral');
    expect(markerKindFor('worker', 'player')).toBeNull();
  });

  it('builds a preview from a saved editor map', () => {
    const map: EditorMapJson = {
      version: 1,
      name: 'm',
      gridW: 4,
      gridH: 4,
      tiles: new Array(16).fill('grass-1'),
      entities: [
        { kind: 'commandCenter', team: 'enemy', cellX: 10, cellY: 20 },
        { kind: 'mineralNode', cellX: 3, cellY: 4 },
        { kind: 'worker', team: 'player', cellX: 1, cellY: 1 },
      ],
    };
    const p = previewFromEditorMap(map);
    expect(p.markers).toEqual([
      { kind: 'base-enemy', cellX: 17, cellY: 27 },
      { kind: 'mineral', cellX: 3, cellY: 4 },
    ]);
    expect(p.tiles).toHaveLength(16);
  });
});
