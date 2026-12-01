import type { TileKind } from '../game/map/types';

export type MarkerKind = 'base-player' | 'base-enemy' | 'mineral' | 'gas';

export interface MapMarker {
  readonly kind: MarkerKind;
  readonly cellX: number;
  readonly cellY: number;
}

export interface MapPreview {
  readonly gridW: number;
  readonly gridH: number;
  readonly tiles: readonly TileKind[];
  readonly markers: readonly MapMarker[];
}

const TERRAIN_RGB: Readonly<Record<'water' | 'wall' | 'dirt' | 'grass' | 'prop', readonly [number, number, number]>> = {
  water: [46, 90, 120],
  wall: [107, 102, 90],
  dirt: [122, 94, 58],
  grass: [61, 104, 46],
  prop: [44, 74, 34],
};

const MARKER_STYLE: Readonly<Record<MarkerKind, { readonly color: string; readonly size: number }>> = {
  'base-player': { color: '#4a8cff', size: 0.07 },
  'base-enemy': { color: '#ff5c5c', size: 0.07 },
  mineral: { color: '#34c8b0', size: 0.025 },
  gas: { color: '#5cee5c', size: 0.03 },
};

export function terrainRgb(kind: TileKind): readonly [number, number, number] {
  if (kind.startsWith('water-')) return TERRAIN_RGB.water;
  if (kind.startsWith('wall-')) return TERRAIN_RGB.wall;
  if (kind.startsWith('dirt-')) return TERRAIN_RGB.dirt;
  if (kind.startsWith('prop-')) return TERRAIN_RGB.prop;
  return TERRAIN_RGB.grass;
}

// Draws terrain at one pixel per cell into an offscreen bitmap, then scales it
// into the target canvas, and puts bases/resources on top so the map is
// recognisable at thumbnail size.
export function drawMapThumbnail(canvas: HTMLCanvasElement, preview: MapPreview): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { gridW, gridH, tiles } = preview;
  const terrain = document.createElement('canvas');
  terrain.width = gridW;
  terrain.height = gridH;
  const tctx = terrain.getContext('2d');
  if (!tctx) return;
  const img = tctx.createImageData(gridW, gridH);
  for (let i = 0; i < gridW * gridH; i++) {
    const kind = tiles[i];
    const [r, g, b] = kind === undefined ? TERRAIN_RGB.grass : terrainRgb(kind);
    img.data[i * 4] = r;
    img.data[i * 4 + 1] = g;
    img.data[i * 4 + 2] = b;
    img.data[i * 4 + 3] = 255;
  }
  tctx.putImageData(img, 0, 0);

  const w = canvas.width;
  const h = canvas.height;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(terrain, 0, 0, w, h);
  const order: readonly MarkerKind[] = ['mineral', 'gas', 'base-enemy', 'base-player'];
  for (const kind of order) {
    const style = MARKER_STYLE[kind];
    const size = Math.max(2, Math.round(style.size * w));
    ctx.fillStyle = style.color;
    for (const m of preview.markers) {
      if (m.kind !== kind) continue;
      const x = (m.cellX / gridW) * w;
      const y = (m.cellY / gridH) * h;
      ctx.fillRect(Math.round(x - size / 2), Math.round(y - size / 2), size, size);
    }
  }
  ctx.strokeStyle = 'rgba(0,0,0,0.6)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
}

export function markerKindFor(kind: string, team: string | undefined): MarkerKind | null {
  if (kind === 'commandCenter') return team === 'enemy' ? 'base-enemy' : team === 'player' ? 'base-player' : null;
  if (kind === 'mineralNode') return 'mineral';
  if (kind === 'gasGeyser') return 'gas';
  return null;
}
