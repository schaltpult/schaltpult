// Overview CSS — VS Code theme variables only, one
// card column at every width, ~8px card padding, ellipsized secondary paths
// ahead of the state label, no pulsing/glow, and reduced-motion honored (no
// animation is defined; the guard keeps any future one honest). Consumed by
// the host-side overview provider, which injects it into the
// nonce'd CSP document — the renderer never writes a <style> element.

import { vscodeUiTokenBlock } from "./uiTokens.js";
import { DOCUMENT_FRAME_RESET } from "./documentFrame.js";

export const OVERVIEW_RULES = `
.overview { display: flex; flex-direction: column; height: 100%; overflow: hidden; color: var(--ui-text); }
.overview-counts { padding: var(--ui-space-xs) var(--ui-space-md); color: var(--ui-text-muted); flex: none; display: flex; align-items: center; gap: var(--ui-space-xs); overflow: hidden; }
.overview-counts-text { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.overview-list { flex: 1 1 auto; overflow-y: auto; overflow-x: hidden; display: flex; flex-direction: column; gap: var(--ui-space-xs); padding: var(--ui-space-xs); }
.overview-empty { padding: var(--ui-space-lg) var(--ui-space-md); color: var(--ui-text-muted); display: flex; flex-direction: column; gap: var(--ui-space-md); align-items: flex-start; }
.overview-empty:empty { display: none; }
.overview-empty-title { color: var(--ui-text); font-weight: 600; font-size: var(--ui-text-md); }
.overview-empty-body { font-size: var(--ui-text-sm); line-height: var(--ui-leading-normal); }
.overview-start { padding: var(--ui-space-xs) 10px; }
.overview-next-input { background: var(--ui-surface-button-secondary); color: var(--ui-text-button-secondary); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-sm); padding: var(--ui-space-xxs) var(--ui-space-md); flex: none; cursor: pointer; font: inherit; font-size: 0.9em; min-height: var(--ui-control-height); }
.overview-next-input:hover { background: var(--ui-hover); }
.overview-next-input:focus-visible { outline: 1px solid var(--ui-focus); }
.overview-next-input[hidden] { display: none; }
.card { display: flex; flex-direction: column; align-items: stretch; gap: var(--ui-space-xs); padding: var(--ui-space-md); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-md); background: var(--vscode-sideBar-background); }
.card-head { display: flex; align-items: flex-start; gap: var(--ui-space-xs); }
.card.selected {
  background: var(--ui-selected-neutral);
  border-color: var(--ui-border-strong);
  box-shadow: inset 2px 0 0 var(--ui-selected-edge);
}
.card.selected:hover { background: var(--ui-selected-neutral); }
/* Attention outranks selection: the warning edge still reads on a selected card. */
.card:has(.card-state[data-primary="needs-input"]),
.card:has(.card-state[data-primary="sign-in-required"]) { box-shadow: inset 3px 0 0 var(--ui-attention); }
.card-main { all: unset; display: flex; flex-direction: column; gap: var(--ui-space-xxs); cursor: pointer; flex: 1 1 auto; min-width: 0; padding: 0; }
.card-main:focus-visible { outline: 1px solid var(--ui-focus); }
.card-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.card-agent, .card-detail, .card-health { color: var(--ui-text-muted); font-size: 0.9em;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.card-status { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ui-space-xs); min-width: 0; }
.card-state { display: inline-flex; align-items: center; gap: var(--ui-space-xs); min-width: 0; }
.card-state::before { content: ""; flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--ui-text-subtle); }
.card-state[data-primary="needs-input"]::before,
.card-state[data-primary="sign-in-required"]::before { background: var(--ui-attention); }
.card-state[data-primary="crashed"]::before,
.card-state[data-primary="error"]::before,
.card-state[data-primary="session-creation-failed"]::before,
.card-state[data-primary="session-unavailable"]::before,
.card-state[data-primary="open-failed"]::before,
.card-state[data-primary="restore-failed"]::before { background: var(--ui-error-marker); }
.card-state[data-primary="working"]::before,
.card-state[data-primary="stopping"]::before,
.card-state[data-primary="connecting"]::before,
.card-state[data-primary="signing-in"]::before,
.card-state[data-primary="opening-session"]::before,
.card-state[data-primary="restoring-session"]::before,
.card-state[data-primary="creating-session"]::before,
.card-state[data-primary="cancelling"]::before { background: var(--ui-accent); }
.card-state[data-primary="ready"]::before { background: var(--ui-success); }
.card-state[data-primary="needs-input"],
.card-state[data-primary="sign-in-required"] { color: var(--ui-attention); }
.card-state[data-primary="crashed"],
.card-state[data-primary="error"],
.card-state[data-primary="session-creation-failed"],
.card-state[data-primary="session-unavailable"],
.card-state[data-primary="open-failed"],
.card-state[data-primary="restore-failed"] { color: var(--ui-error-marker); }
.card-time { color: var(--ui-text-muted); font-size: 0.9em; font-variant-numeric: tabular-nums; white-space: nowrap; flex: none; }
.card-pinned, .card-draft, .card-queued, .card-background { color: var(--ui-text-badge); background: var(--ui-surface-badge);
  border-radius: var(--ui-radius-md); padding: 0 var(--ui-space-xs); font-size: 0.85em; flex: none; }
.unread-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--vscode-activityBarBadge-background, var(--ui-focus)); flex: none; }
.card-menu { all: unset; cursor: pointer; padding: var(--ui-space-xxs) var(--ui-space-sm); flex: none; color: var(--ui-text); }
.card-menu:focus-visible { outline: 1px solid var(--ui-focus); }
.card-menu-popup { display: flex; flex-direction: column; background: var(--ui-surface-menu); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-md); }
.card-menu-item { all: unset; padding: var(--ui-space-xs) var(--ui-space-md); cursor: pointer; }
.card-menu-item:hover { background: var(--ui-hover); }
.card-menu-item:focus-visible { outline: 1px solid var(--ui-focus); }
.card-rename { width: 100%; box-sizing: border-box; }
.card-local { display: flex; flex-direction: column; gap: var(--ui-space-xs); }
.card-children { display: flex; flex-direction: column; gap: var(--ui-space-xxs); margin-top: var(--ui-space-xxs); }
.card-confirm { display: flex; flex-direction: column; gap: var(--ui-space-xs); padding: var(--ui-space-sm); border: 1px solid var(--vscode-inputValidation-warningBorder, var(--ui-border)); border-radius: var(--ui-radius-md); }
.card-confirm-text { color: var(--ui-text-muted); }
.card-confirm-stop { color: var(--ui-error-marker); }
.card-descendant { color: var(--ui-text-muted); font-size: 0.9em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* VS Code compact card: title on line 1, agent/project and state/time on line 2. */
.overview-compact .card-main { flex-direction: row; flex-wrap: wrap; align-items: baseline; column-gap: var(--ui-space-xs); row-gap: 0; }
.overview-compact .card-title { flex: 1 0 100%; min-width: 0; -webkit-line-clamp: 1; }
.overview-compact .card-agent { flex: 0 1 auto; min-width: 0; }
.overview-compact .card-status { flex: 0 1 auto; min-width: 0; color: var(--ui-text-muted); }
.overview-compact .card-status::before { content: "·"; color: var(--ui-text-muted); }
.overview-compact .card-detail, .overview-compact .card-health, .overview-compact .card-descendant { flex: 1 0 100%; }
.overview-compact .card-time::before { content: "·"; margin-inline-end: var(--ui-space-xs); color: var(--ui-text-muted); }
.card-disclosure { all: unset; cursor: pointer; padding: var(--ui-space-xxs) var(--ui-space-xs); flex: none; color: var(--ui-text); }
.card-disclosure:focus-visible { outline: 1px solid var(--ui-focus); }
.child-row { display: flex; align-items: center; gap: var(--ui-space-xs); padding: var(--ui-space-xxs) var(--ui-space-md); color: var(--ui-text-muted); }
.child-row[hidden] { display: none; }
.child-row.indent-1 { padding-left: 0; }
.child-row.indent-2 { padding-left: 32px; }
.child-row.indent-3 { padding-left: 48px; }
.child-row.error .child-state { color: var(--ui-error-marker); }
.child-row-main { all: unset; display: flex; align-items: center; gap: var(--ui-space-xs); cursor: pointer; flex: 1 1 auto; min-width: 0; padding: 0; font-size: 0.9em; }
.child-row-main:focus-visible { outline: 1px solid var(--ui-focus); }
.child-title { font-weight: 400; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.child-state { flex: none; }
.child-input-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ui-attention); flex: none; }
.child-cancel, .child-cancel-confirm-stop, .child-cancel-confirm-keep { background: var(--ui-surface-button-secondary); color: var(--ui-text-button-secondary); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-sm); padding: var(--ui-space-xxs) var(--ui-space-md); flex: none; cursor: pointer; font: inherit; font-size: 0.9em; }
.child-cancel:hover, .child-cancel-confirm-stop:hover, .child-cancel-confirm-keep:hover { background: var(--ui-hover); }
.child-cancel:focus-visible, .child-cancel-confirm-stop:focus-visible, .child-cancel-confirm-keep:focus-visible { outline: 1px solid var(--ui-focus); }
.child-cancel-confirm { display: flex; align-items: center; gap: var(--ui-space-xs); padding: var(--ui-space-xs); border: 1px solid var(--vscode-inputValidation-warningBorder, var(--ui-border)); border-radius: var(--ui-radius-md); font-size: 0.9em; }
.child-cancel-confirm-text { color: var(--ui-text-muted); }
.child-cancel-confirm-stop { color: var(--ui-error-marker); }
.child-row-disclosure { all: unset; display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; height: 16px; cursor: pointer; color: var(--ui-text); }
.child-row-disclosure svg { transition: transform 0.1s ease; }
.child-row-disclosure[aria-expanded="true"] svg { transform: rotate(90deg); }
.child-row-disclosure:focus-visible { outline: 1px solid var(--ui-focus); }
/* 23-07 (RCVY-06): a historical (retired-generation) row renders muted —
 * agent-reported history, never presented as live work. */
.child-row.historical { opacity: 0.7; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
@media (forced-colors: active) {
  .card.selected { outline: 2px solid Highlight; outline-offset: -2px; }
  .card-state::before { background: CanvasText; forced-color-adjust: auto; }
  .card:has(.card-state[data-primary="needs-input"]),
  .card:has(.card-state[data-primary="sign-in-required"]) { box-shadow: none; border-left: 3px solid CanvasText; }
}
@media (prefers-reduced-motion: reduce) {
  .overview *, .overview *::before, .overview *::after { animation: none !important; transition: none !important; }
}
`;

/** The VS Code stylesheet: the `--ui-*` token block (VSCODE_UI_TOKENS), then the rules. */
export const OVERVIEW_STYLES = `${vscodeUiTokenBlock()}${DOCUMENT_FRAME_RESET}${OVERVIEW_RULES}`;
