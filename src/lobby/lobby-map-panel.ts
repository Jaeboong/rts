import { choice, el } from './dom';
import { panel, type LobbyActions, type LobbyState } from './lobby-widgets';
import { DEFAULT_MAP } from './match-config';

export const DEFAULT_MAP_LABEL = 'Expansion Front';

function thumb(src: string | undefined, className: string): HTMLElement {
  if (src === undefined) return el('span', { className: `${className} is-loading`, attrs: { 'aria-hidden': 'true' } });
  return el('img', { className, attrs: { src, alt: '' } });
}

export function mapPanel(s: LobbyState, a: LobbyActions, busy: boolean): HTMLElement {
  const entries = [
    { key: DEFAULT_MAP, name: DEFAULT_MAP_LABEL, sub: 'Default preset · 2 players' },
    ...s.maps.map((m) => ({ key: m, name: m, sub: 'Saved map' })),
  ];
  const selected = entries.find((m) => m.key === s.cfg.mapKey) ?? entries[0];
  return panel(
    '01',
    'Theater',
    el(
      'figure',
      { className: 'lb-map-hero' },
      thumb(s.thumbs.get(s.cfg.mapKey), 'lb-map-hero-img'),
      el('figcaption', {}, el('span', { className: 'lb-name' }, selected?.name ?? ''),
        el('span', { className: 'lb-legend' },
          el('i', { className: 'is-player' }), 'You ', el('i', { className: 'is-enemy' }), 'Enemy ', el('i', { className: 'is-res' }), 'Resources')),
    ),
    el(
      'div',
      { className: 'lb-maps', attrs: { role: 'radiogroup', 'aria-label': 'Map' } },
      ...entries.map((m) =>
        choice('lb-card lb-map', s.cfg.mapKey === m.key, `map:${m.key}`, () => a.change({ ...s.cfg, mapKey: m.key }), busy,
          thumb(s.thumbs.get(m.key), 'lb-thumb'),
          el('span', {}, el('div', { className: 'lb-name' }, m.name), el('div', { className: 'lb-sub' }, m.sub)),
        ),
      ),
    ),
  );
}
