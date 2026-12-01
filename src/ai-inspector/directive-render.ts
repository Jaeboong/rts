import type { EntityId, Vec2 } from '../types';
import type { Directive } from '../game/players/agents/types';

/**
 * Phase 68-A — Forward-compat extension for Directive fields landing in 68-B
 * (parallel work). Both extras are optional, so a current-shape Directive is
 * structurally assignable to DirectiveView — when 68-B adds the real fields the
 * inspector picks them up without further edits. We deliberately avoid `as`
 * casts here: the structural assignment in renderDirectiveInto's local
 * `ext: DirectiveView = directive` line carries the forward-compat read.
 */
export interface HarassTargetPos {
  readonly type: 'pos';
  readonly pos: Vec2;
}
export interface HarassTargetId {
  readonly type: 'id';
  readonly targetId: EntityId;
}
export type HarassTarget = HarassTargetPos | HarassTargetId;

export interface DirectiveExtras {
  readonly stagingPos?: Vec2;
  readonly harassTarget?: HarassTarget;
}

export type DirectiveView = Directive & DirectiveExtras;

/**
 * Render the Commander's Directive into the bottom-left panel: existing
 * directive-grid (full snapshot of the directive object) followed by two
 * projection sub-sections — TO PRODUCTION and TO COMBAT — that mirror what the
 * production-prompt.ts and combat-prompt.ts currently surface to those agents.
 * The user reads these to answer "what is the Commander telling each agent
 * right now?" at a glance.
 */
export function renderDirectiveInto(target: HTMLElement, directive: Directive): void {
  target.innerHTML = '';
  const ext: DirectiveView = directive;
  target.appendChild(buildDirectiveGrid(ext));
  target.appendChild(buildToProductionSection(ext));
  target.appendChild(buildToCombatSection(ext));
}

function buildDirectiveGrid(d: DirectiveView): HTMLElement {
  const dl = document.createElement('dl');
  dl.className = 'directive-grid';
  appendDirRow(dl, 'army', describeArmyTargetShort(d));
  appendDirRow(dl, 'expansion', d.expansionPriority);
  appendDirRow(dl, 'production', d.productionFocus);
  appendDirRow(dl, 'defense', d.defensePosture);
  appendDirRow(dl, 'set @ tick', String(d.setAtTick));
  if (d.notes !== undefined && d.notes.length > 0) {
    appendDirRow(dl, 'notes', d.notes);
  }
  return dl;
}

function buildToProductionSection(d: DirectiveView): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'directive-section';
  wrap.dataset.section = 'to-production';

  const heading = document.createElement('div');
  heading.className = 'directive-section-heading';
  heading.textContent = '### TO PRODUCTION';
  wrap.appendChild(heading);

  const dl = document.createElement('dl');
  dl.className = 'directive-grid';
  appendDirRow(dl, 'productionFocus', d.productionFocus);
  appendDirRow(dl, 'expansionPriority', d.expansionPriority);
  appendDirRow(dl, 'defensePosture', d.defensePosture);
  if (d.buildHub !== undefined) {
    appendDirRow(
      dl,
      'buildHub',
      `cellX=${d.buildHub.cellX}, cellY=${d.buildHub.cellY}`,
    );
  }
  if (d.notes !== undefined && d.notes.length > 0) {
    appendDirRow(dl, 'notes', d.notes);
  }
  wrap.appendChild(dl);
  return wrap;
}

function buildToCombatSection(d: DirectiveView): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'directive-section';
  wrap.dataset.section = 'to-combat';

  const heading = document.createElement('div');
  heading.className = 'directive-section-heading';
  heading.textContent = '### TO COMBAT';
  wrap.appendChild(heading);

  const dl = document.createElement('dl');
  dl.className = 'directive-grid';
  appendDirRow(dl, 'armyTarget', formatArmyTargetCombat(d.armyTarget));
  appendDirRow(dl, 'defensePosture', d.defensePosture);
  if (d.stagingPos !== undefined) {
    appendDirRow(
      dl,
      'stagingPos',
      `{ x: ${d.stagingPos.x}, y: ${d.stagingPos.y} }`,
    );
  }
  if (d.harassTarget !== undefined) {
    appendDirRow(dl, 'harassTarget', formatHarassTarget(d.harassTarget));
  }
  if (d.notes !== undefined && d.notes.length > 0) {
    appendDirRow(dl, 'notes', d.notes);
  }
  wrap.appendChild(dl);
  return wrap;
}

function appendDirRow(dl: HTMLElement, label: string, value: string): void {
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  dd.textContent = value;
  dl.appendChild(dt);
  dl.appendChild(dd);
}

/**
 * Top-of-panel summary form used inside the existing directive-grid (kept
 * compact so the row stays one line). Distinct from formatArmyTargetCombat
 * which mirrors the per-agent prompt format.
 */
function describeArmyTargetShort(d: DirectiveView): string {
  const t = d.armyTarget;
  switch (t.type) {
    case 'idle':
      return 'idle';
    case 'defend':
      return 'defend';
    case 'attack':
      return `attack #${t.targetId}`;
    case 'attackMove':
      return `attack-move (${Math.round(t.pos.x)}, ${Math.round(t.pos.y)})`;
  }
}

/**
 * TO COMBAT projection format. Asymmetric `px=`/`y=` follows the spec — px is
 * a pixel-coord prefix hint; y stays plain so the pair reads as "(pixel) X,
 * Y". `Math.round` so we don't surface fractional pixels in the inspector.
 */
function formatArmyTargetCombat(t: Directive['armyTarget']): string {
  switch (t.type) {
    case 'idle':
      return 'idle';
    case 'defend':
      return 'defend';
    case 'attack':
      return `attack(targetId=${t.targetId})`;
    case 'attackMove':
      return `attackMove(px=${Math.round(t.pos.x)},y=${Math.round(t.pos.y)})`;
  }
}

function formatHarassTarget(h: HarassTarget): string {
  switch (h.type) {
    case 'pos':
      return `pos(x=${Math.round(h.pos.x)}, y=${Math.round(h.pos.y)})`;
    case 'id':
      return `id(targetId=${h.targetId})`;
  }
}
