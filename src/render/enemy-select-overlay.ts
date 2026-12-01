import type { HUDState } from './ui';

// True until the DOM lobby (src/lobby) deploys a match. The loop freezes the
// sim and the click handler swallows canvas input while this holds.
export function isEnemySelectOverlayActive(hud: HUDState | undefined): boolean {
  return hud?.enemyOverlayDismissed !== true;
}
