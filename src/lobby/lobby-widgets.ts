import { el } from './dom';
import type { MatchConfig } from './match-config';
import type { Effort } from './model-catalog';

export type LobbyPhase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'busy'; readonly text: string }
  | { readonly kind: 'error'; readonly text: string };

export interface LobbyState {
  readonly cfg: MatchConfig;
  readonly maps: readonly string[];
  // Map key → rendered minimap data URL, filled in as previews load.
  readonly thumbs: ReadonlyMap<string, string>;
  readonly phase: LobbyPhase;
}

export interface LobbyActions {
  readonly change: (cfg: MatchConfig) => void;
  readonly deploy: () => void;
  readonly reset: () => void;
}

export const EFFORT_LABEL: Record<Effort, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-High', max: 'Max' };

export function segmented<T extends string | number>(
  name: string,
  options: readonly T[],
  current: T | null,
  label: (v: T) => string,
  onPick: (v: T) => void,
  isDisabled: (v: T) => boolean = () => false,
  className = 'lb-seg',
): HTMLElement {
  return el(
    'div',
    { className, attrs: { role: 'radiogroup', 'aria-label': name } },
    ...options.map((v) =>
      el(
        'button',
        {
          attrs: {
            type: 'button',
            role: 'radio',
            'aria-checked': v === current ? 'true' : 'false',
            'data-focus': `${name}:${v}`,
            disabled: isDisabled(v),
          },
          onClick: () => onPick(v),
        },
        label(v),
      ),
    ),
  );
}

export function panel(index: string, title: string, ...children: readonly (HTMLElement | null)[]): HTMLElement {
  return el('section', { className: 'lb-panel' }, el('h2', { className: 'lb-h2' }, el('i', {}, index), title), ...children);
}
