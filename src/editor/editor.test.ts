import { describe, expect, it } from 'vitest';
import { GRID_W } from '../types';
import {
  createEditorState,
  DEFAULT_MINERAL_REMAINING,
  eraseAtCell,
  paintBrush,
  paintTile,
  placeSelectedEntity,
} from './editor-state';
import {
  applyEditorMap,
  deserializeEditorMap,
  serializeEditorState,
} from './editor-io';

describe('map editor logic', () => {
  it('paints a tile at the selected cell', () => {
    const state = createEditorState();
    state.selectedTile = 'wall-1';

    expect(paintTile(state, 3, 4)).toBe(true);

    expect(state.tiles[4 * GRID_W + 3]).toBe('wall-1');
  });

  it('paintBrush size 1 paints a single cell', () => {
    const state = createEditorState();
    state.selectedTile = 'wall-1';
    state.brushSize = 1;

    expect(paintBrush(state, 3, 4)).toBe(true);

    expect(state.tiles[4 * GRID_W + 3]).toBe('wall-1');
    expect(state.tiles[4 * GRID_W + 4]).toBe('grass-1');
    expect(state.tiles[5 * GRID_W + 3]).toBe('grass-1');
  });

  it('paintBrush size 2 paints a 2x2 block anchored top-left', () => {
    const state = createEditorState();
    state.selectedTile = 'water-1';
    state.brushSize = 2;

    expect(paintBrush(state, 3, 4)).toBe(true);

    expect(state.tiles[4 * GRID_W + 3]).toBe('water-1');
    expect(state.tiles[4 * GRID_W + 4]).toBe('water-1');
    expect(state.tiles[5 * GRID_W + 3]).toBe('water-1');
    expect(state.tiles[5 * GRID_W + 4]).toBe('water-1');
    expect(state.tiles[4 * GRID_W + 5]).toBe('grass-1');
    expect(state.tiles[6 * GRID_W + 3]).toBe('grass-1');
  });

  it('places the selected entity at a cell with the selected team', () => {
    const state = createEditorState();
    state.selectedEntity = { kind: 'commandCenter' };
    state.selectedTeam = 'enemy';

    const entity = placeSelectedEntity(state, 13, 218);

    expect(entity).toEqual({ kind: 'commandCenter', team: 'enemy', cellX: 13, cellY: 218 });
    expect(state.entities).toHaveLength(1);
  });

  it('places a unit with the selected team', () => {
    const state = createEditorState();
    state.selectedEntity = { kind: 'marine' };
    state.selectedTeam = 'enemy';

    const entity = placeSelectedEntity(state, 5, 5);

    expect(entity).toEqual({ kind: 'marine', team: 'enemy', cellX: 5, cellY: 5 });
  });

  it('supplyDepot honors selectedTeam (regression: was hardcoded to player)', () => {
    const state = createEditorState();
    state.selectedEntity = { kind: 'supplyDepot' };
    state.selectedTeam = 'enemy';

    const entity = placeSelectedEntity(state, 7, 7);

    expect(entity?.team).toBe('enemy');
  });

  it('mineralNode ignores selectedTeam and stays neutral', () => {
    const state = createEditorState();
    state.selectedEntity = { kind: 'mineralNode' };
    state.selectedTeam = 'enemy';

    const entity = placeSelectedEntity(state, 9, 9);

    expect(entity).toEqual({ kind: 'mineralNode', cellX: 9, cellY: 9, remaining: DEFAULT_MINERAL_REMAINING });
  });

  it('enemyDummy is always team enemy regardless of selectedTeam', () => {
    const state = createEditorState();
    state.selectedEntity = { kind: 'enemyDummy' };
    state.selectedTeam = 'player';

    const entity = placeSelectedEntity(state, 11, 11);

    expect(entity).toEqual({ kind: 'enemyDummy', team: 'enemy', cellX: 11, cellY: 11 });
  });

  it('erases the topmost entity before resetting a tile', () => {
    const state = createEditorState();
    state.selectedEntity = { kind: 'mineralNode' };
    placeSelectedEntity(state, 17, 220);

    expect(eraseAtCell(state, 18, 221)).toBe('entity');
    expect(state.entities).toHaveLength(0);

    state.selectedTile = 'water-1';
    paintTile(state, 18, 221);
    expect(eraseAtCell(state, 18, 221)).toBe('tile');
    expect(state.tiles[221 * GRID_W + 18]).toBe('grass-1');
  });

  it('roundtrips editor JSON state', () => {
    const state = createEditorState();
    state.name = 'test map';
    state.selectedTile = 'dirt-1';
    paintTile(state, 5, 6);
    state.selectedEntity = { kind: 'mineralNode' };
    placeSelectedEntity(state, 17, 220);

    const parsed = deserializeEditorMap(serializeEditorState(state));
    const restored = createEditorState();
    applyEditorMap(restored, parsed);

    expect(restored.name).toBe('test map');
    expect(restored.tiles[6 * GRID_W + 5]).toBe('dirt-1');
    expect(restored.entities).toEqual([
      { kind: 'mineralNode', cellX: 17, cellY: 220, remaining: DEFAULT_MINERAL_REMAINING },
    ]);
  });
});
