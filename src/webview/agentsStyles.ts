// Full Agents-view CSS — VS Code theme
// variables ONLY (no hex literals), consumed host-side by the agents provider
// into the nonce'd CSP document; the renderer never writes a <style> element.
// Tier-1 actions are always visible; tier-2 session actions are display:none
// until hover/focus, so a resting row gives their width back to its content.

import { vscodeUiTokenBlock } from "./uiTokens.js";
import { DOCUMENT_FRAME_RESET } from "./documentFrame.js";

/** The filter box; the web app has it outside of the list, over all projects. */
export const AGENTS_FILTER_RULES = `
.agents-filter { flex: none; padding: var(--ui-space-xs) var(--ui-space-sm); }
.agents-filter[hidden], .agents-filter-none[hidden] { display: none; }
.agents-filter-input { box-sizing: border-box; width: 100%; min-height: var(--ui-control-height); padding: 0 var(--ui-space-sm); font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--ui-border)); border-radius: var(--ui-radius-sm); }
.agents-filter-input::placeholder { color: var(--ui-text-muted); }
.agents-filter-input:focus { outline: 1px solid var(--ui-focus); outline-offset: -1px; }
.agents-filter-none { margin: var(--ui-space-xs) 0 0; color: var(--ui-text-muted); }
`;

export const AGENTS_RULES = `
[hidden] { display: none !important; }
.agents { display: flex; flex-direction: column; height: 100%; overflow: hidden; color: var(--ui-text); }
.agents-list[role="tree"] { flex: 1 1 auto; overflow-y: auto; overflow-x: hidden; padding: var(--ui-space-xxs) 0; outline: none; }
.agents-row { display: flex; align-items: center; gap: var(--ui-space-xs); height: var(--ui-row-height); padding: 0 0 0 var(--ui-space-xs); position: relative; }
.agents-row.agents-session, .agents-row.agents-hint { height: 22px; padding-left: 24px; }
.agents-row:hover { background: var(--ui-hover); }
.agents-row.focused { background: var(--ui-selected); color: var(--ui-text-selected); }
.agents-row:focus { outline: none; }
.agents-row:focus-visible { outline: 1px solid var(--ui-focus); }
.agents-hint .row-label { color: var(--ui-text-muted); }
.agents-hint .row-icon { color: var(--ui-text-muted); }
.agents-hint.hint-error .row-label, .agents-hint.hint-error .row-icon { color: var(--ui-error-marker); }
.agents-hint.hint-warning .row-label, .agents-hint.hint-warning .row-icon { color: var(--vscode-editorWarning-foreground); }
.row-chevron { flex: none; display: inline-flex; color: var(--ui-text-muted); transition: transform 0.1s ease; }
.agents-row.expanded > .row-chevron { transform: rotate(90deg); }
.agents-row:not(.expanded) > .row-chevron { transform: rotate(0deg); }
.row-icon { flex: none; display: inline-flex; color: var(--ui-text-muted); }
.row-icon.spinner svg { animation: agents-spin 1s linear infinite; }
.row-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row-desc { flex: none; color: var(--ui-text-muted); font-size: inherit; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row-actions { flex: none; display: inline-flex; gap: var(--ui-space-xxs); }
.agents-agent > .row-actions { display: inline-flex; }
.agents-session > .row-actions { display: none; }
.agents-session:hover > .row-actions,
.agents-session:focus > .row-actions,
.agents-session.focused > .row-actions { display: inline-flex; }
.icon-btn { all: unset; cursor: pointer; padding: var(--ui-space-xxs); display: inline-flex; color: inherit; }
.icon-btn.row-menu-btn { margin-left: 0; }
.icon-btn:focus-visible { outline: 1px solid var(--ui-focus); }
.icon-btn:hover { background: var(--ui-hover); color: var(--ui-text); }
.row-menu-popup { display: flex; flex-direction: column; position: absolute; right: 8px; z-index: 10; min-width: 160px; background: var(--ui-surface-menu); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-md); box-shadow: var(--ui-elevation-popup); }
.row-menu-item { all: unset; padding: var(--ui-space-xs) var(--ui-space-md); cursor: pointer; }
.row-menu-item:hover { background: var(--ui-hover); }
.row-menu-item:focus-visible { outline: 1px solid var(--ui-focus); }
.agents-empty { display: flex; flex-direction: column; align-items: flex-start; gap: var(--ui-space-sm); padding: var(--ui-space-xl) var(--ui-space-md); color: var(--ui-text-muted); }
.agents-row.has-inline { height: auto; flex-wrap: wrap; align-items: flex-start; }
.agents-row[aria-disabled="true"] { cursor: default; }
.agents-inline { display: flex; flex-direction: column; flex-basis: 100%; gap: var(--ui-space-xs); margin-left: 34px; padding: var(--ui-space-xs) var(--ui-space-md); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-md); background: var(--vscode-editorWidget-background); }
.agents-inline:focus-visible { outline: 1px solid var(--ui-focus); }
.agents-inline[data-kind="consent"] { border-color: var(--vscode-inputValidation-warningBorder); }
.agents-inline-prompt { margin: 0; }
.agents-consent-facts { max-height: 200px; overflow-y: auto; overflow-wrap: anywhere; display: flex; flex-direction: column; gap: var(--ui-space-xxs); }
.agents-inline-fact { display: flex; flex-wrap: wrap; gap: var(--ui-space-xs); margin: 0; overflow-wrap: anywhere; }
.agents-inline-fact-label { color: var(--ui-text-muted); }
.agents-inline-mono { font-family: var(--vscode-editor-font-family); overflow-wrap: anywhere; }
.agents-inline-value { overflow-wrap: anywhere; }
.agents-inline-note { margin: 0; color: var(--vscode-list-warningForeground); overflow-wrap: anywhere; }
.agents-inline-actions { display: flex; gap: var(--ui-space-xs); }
.agents-inline-action, .agents-inline-cancel { all: unset; display: inline-flex; align-items: center; min-height: var(--ui-control-height); padding: 0 var(--ui-space-lg); cursor: pointer; font-size: 12px; font-weight: 600; border: 1px solid var(--ui-border); border-radius: var(--ui-radius-sm); }
.agents-inline-action:focus-visible, .agents-inline-cancel:focus-visible { outline: 1px solid var(--ui-focus); }
.agents-inline[data-kind="consent"] .agents-inline-action { background: var(--ui-accent); color: var(--ui-text-on-accent); border-color: var(--ui-accent); }
.agents-inline:is([data-kind="forget"], [data-kind="delete"]) .agents-inline-action { color: var(--ui-error); }
.row-status { flex: none; font-size: 12px; overflow-wrap: anywhere; }
.row-status[data-tone="info"] { color: var(--ui-text-muted); }
.row-status[data-tone="error"] { color: var(--ui-error); }
/* An error sentence is wider than the rail leaves beside the label: own line. */
.agents-row:has(> .row-status[data-tone="error"]) { height: auto; min-height: var(--ui-control-height); flex-wrap: wrap; }
.agents-row > .row-status[data-tone="error"] { flex-basis: 100%; }
@keyframes agents-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
@media (forced-colors: active) {
  .agents-inline { border: 1px solid CanvasText; forced-color-adjust: auto; }
  .agents-inline-action, .agents-inline-cancel { border: 1px solid CanvasText; }
  .row-status[data-tone="error"] { color: CanvasText; forced-color-adjust: auto; }
  .agents-row[aria-disabled="true"] .row-label { color: GrayText; }
}
@media (prefers-reduced-motion: reduce) {
  .agents *, .agents *::before, .agents *::after { animation: none !important; transition: none !important; }
}
`;

/** The VS Code stylesheet: the `--ui-*` token block (VSCODE_UI_TOKENS), then the rules. */
export const AGENTS_STYLES = `${vscodeUiTokenBlock()}${DOCUMENT_FRAME_RESET}${AGENTS_RULES}${AGENTS_FILTER_RULES}`;
