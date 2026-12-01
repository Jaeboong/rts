import './lobby.css';

import { renderLobby, type LobbyPhase, type LobbyState } from './lobby-view';
import { DEFAULT_MAP, DEFAULT_MATCH_CONFIG, describeOpponent, normalizeMatchConfig, type MatchConfig } from './match-config';

const STORAGE_KEY = 'rts2.lobby.v1';

export interface StepResult {
  readonly ok: boolean;
  readonly message: string;
}

export interface LobbyHost {
  readonly fetchMaps: () => Promise<readonly string[]>;
  readonly loadCustomMap: (name: string) => Promise<StepResult>;
  readonly startBackend: (kind: 'claude' | 'codex') => Promise<StepResult>;
  // Applies resources/speed/faction and installs the configured enemy player.
  readonly applyMatch: (cfg: MatchConfig) => void;
}

function readSaved(): unknown {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === null ? null : JSON.parse(raw);
  } catch (err) {
    console.warn('[lobby] ignoring unreadable saved settings', err);
    return null;
  }
}

function save(cfg: MatchConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch (err) {
    console.warn('[lobby] could not persist settings', err);
  }
}

function trimError(msg: string): string {
  const lastLine = msg.trim().split(/\r?\n/).filter((l) => l.trim().length > 0).pop() ?? 'unknown error';
  return lastLine.length > 140 ? `${lastLine.slice(0, 137)}…` : lastLine;
}

export function mountLobby(container: HTMLElement, host: LobbyHost, onDismiss: () => void): void {
  const root = document.createElement('div');
  root.className = 'lobby-root';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Match setup');
  container.append(root);

  const saved = readSaved();
  let touched = false;
  let state: LobbyState = { cfg: normalizeMatchConfig(saved, []), maps: [], phase: { kind: 'idle' } };

  const setState = (next: Partial<LobbyState>): void => {
    state = { ...state, ...next };
    render();
  };
  const setPhase = (phase: LobbyPhase): void => setState({ phase });

  const deploy = async (): Promise<void> => {
    if (state.phase.kind === 'busy') return;
    const cfg = state.cfg;
    save(cfg);
    if (cfg.mapKey !== DEFAULT_MAP) {
      setPhase({ kind: 'busy', text: `Loading map ${cfg.mapKey}…` });
      const res = await host.loadCustomMap(cfg.mapKey);
      if (!res.ok) return setPhase({ kind: 'error', text: `Map failed: ${trimError(res.message)}` });
    }
    if (cfg.provider !== 'scripted') {
      const name = cfg.provider === 'claude' ? 'Claude (Nanoclaw)' : 'Codex (OpenClaw)';
      setPhase({ kind: 'busy', text: `Starting ${name} backend… cold start can take 30–90s` });
      const res = await host.startBackend(cfg.provider);
      if (!res.ok) return setPhase({ kind: 'error', text: `Backend failed: ${trimError(res.message)}` });
    }
    host.applyMatch(cfg);
    console.info(`[lobby] deployed vs ${describeOpponent(cfg)}`);
    root.classList.add('is-leaving');
    window.setTimeout(() => root.remove(), 230);
    onDismiss();
  };

  const actions = {
    change: (cfg: MatchConfig): void => {
      touched = true;
      save(cfg);
      setState({ cfg, phase: state.phase.kind === 'error' ? { kind: 'idle' } : state.phase });
    },
    deploy: (): void => void deploy(),
    reset: (): void => {
      touched = true;
      save(DEFAULT_MATCH_CONFIG);
      setState({ cfg: DEFAULT_MATCH_CONFIG, phase: { kind: 'idle' } });
    },
  };

  function render(): void {
    renderLobby(root, state, actions);
  }

  // Keep game hotkeys (camera pan, build shortcuts) from firing behind the modal.
  root.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter' && !(ev.target instanceof HTMLButtonElement)) {
      ev.preventDefault();
      actions.deploy();
    }
  });
  root.tabIndex = -1;

  render();
  root.focus();
  root.querySelector<HTMLElement>('[data-focus="deploy"]')?.focus();

  void host
    .fetchMaps()
    .then((maps) => {
      // A saved custom map can only be validated once the real list arrives.
      setState({ maps, cfg: normalizeMatchConfig(touched ? state.cfg : saved ?? state.cfg, maps) });
    })
    .catch((err: unknown) => console.warn('[lobby] map list unavailable', err));
}
