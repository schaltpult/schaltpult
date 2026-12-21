// Component layer, browser shell part: the shell's own button selectors and the shell-only
// primitives (dot, appearance swatches). The shared primitives (`.acp-btn`, icon button, chip,
// card, kbd, inputs) live in ../componentStyles.ts and load with PANEL_RULES.

import { buttonForcedColors, buttonRules, type ButtonSelectors } from "../componentStyles.js";

/** The shell's button selector inventory, as `:where()` lists (see buttonRules). */
const BUTTON_SELECTORS = `:where(
    #select-project, #files-toggle, #projects-toggle, #stop-chat, #new-conversation, #duplicate-tab, #attention,
    #shell-drawer-close, #catalog-retry, #running-search,
    [data-role="traffic-toggle"], [data-role="traffic-clear"],
    [data-role="traffic-confirm"] button, [data-role="report-read"], [data-role="report-copy"],
    [data-role="launcher-actions"] button,
    #settings-notice button, #settings-conflict button,
    #configuration-notice button, #configuration-conflict button,
    .configuration-row button, #configuration-form button, #configuration-removal button,
    #recents .open-recent, #recents .open-in-new-tab, #recents .forget-project,
    #recents li[data-project-id] button, #files-controls button, #files-content-head button, .files-state-action,
    #stop-decision button, #stopped-work button, .pending-request-open,
    .rejected-work-restore, .failed-work-detail, .failed-work-recover, .failed-work-discard,
    .failed-work-replace, .failed-work-append, .failed-work-cancel, .failed-work-confirm button,
    .overview-start)`;

const PRIMARY_SELECTORS = `:where(
    #select-project, [data-role="report-read"], #launcher-start)`;

const DANGER_SELECTORS = `:where(
    #stop-chat, #recents .forget-project,
    .configuration-row .remove-agent, .configuration-row .remove-override,
    .failed-work-confirm .failed-work-discard)`;

const SHELL_BUTTONS: ButtonSelectors = { all: BUTTON_SELECTORS, primary: PRIMARY_SELECTORS, danger: DANGER_SELECTORS };

/** The component layer, browser shell part. Appended after the shell styles so it wins by
 * source order within its own specificity. */
export const STANDALONE_COMPONENTS = `
  /* One button definition, joined by the shell's selectors. */
  ${buttonRules(SHELL_BUTTONS)}
  /* A ghost chat button that also matches a shell selector keeps the ghost look: the shared
     ghost rule sits earlier in the sheet than this list. */
  :where(.acp-btn[data-variant="ghost"]) {
    background: transparent; border-color: transparent; box-shadow: none;
  }
  :where(.acp-btn[data-variant="ghost"]):hover {
    background: var(--ui-surface-widget); border-color: var(--ui-border);
  }
  /* UI-SPEC §7.1/§7.2/§10.2: the pending strip and the failed-work section
     never animate, so their controls stay instant in both motion modes. */
  :where(.pending-request-open, .rejected-work-restore, .failed-work-detail,
    .failed-work-recover, .failed-work-discard, .failed-work-replace,
    .failed-work-append, .failed-work-cancel, .failed-work-confirm button) {
    transition: none;
  }

  .acp-dot {
    display: inline-block; width: 8px; height: 8px; flex: none;
    border-radius: var(--acp-radius-pill); background: var(--acp-text-3);
  }
  .acp-dot[data-tone="ok"] { background: var(--acp-ok); }
  .acp-dot[data-tone="warn"] { background: var(--acp-warn); }
  .acp-dot[data-tone="bad"] { background: var(--acp-bad); }
  .acp-dot[data-tone="info"] { background: var(--acp-info); }
  .acp-dot[data-tone="running"] { background: var(--acp-accent); animation: acp-dot-pulse 1.4s var(--acp-ease) infinite; }
  @keyframes acp-dot-pulse { 50% { opacity: .45; } }

  .files-gutter { font-variant-numeric: tabular-nums; }

  /* Round 2 (F23): the theme swatches and the System mapping selects. The
     swatch row is a preview only: the theme name is the accessible choice. */
  .appearance-swatches { display: flex; gap: var(--acp-1); margin-top: var(--acp-1); }
  .appearance-swatch {
    width: 16px; height: 16px; border-radius: var(--acp-radius-pill);
    border: 1px solid var(--acp-border-strong); box-sizing: border-box;
  }
  .appearance-system {
    display: grid; gap: var(--acp-2); padding: var(--acp-2) var(--acp-3);
    border: 1px solid var(--acp-border); border-radius: var(--acp-radius-md);
    background: var(--acp-surface-2);
  }
  .appearance-system[hidden] { display: none; }
  .appearance-system-hint { margin: 0; font-size: var(--acp-text-xs); line-height: 1.4; color: var(--acp-text-2); }
  .appearance-select {
    display: grid; grid-template-columns: minmax(0, 96px) minmax(0, 1fr);
    align-items: center; gap: var(--acp-2);
  }
  .appearance-select label { font-size: var(--acp-text-sm); font-weight: 500; color: var(--acp-text-2); }

  /* Stage 2.6: forced colors for the shell primitives. */
  @media (forced-colors: active) {
    ${buttonForcedColors(SHELL_BUTTONS)}
    .acp-dot { border-color: CanvasText; forced-color-adjust: auto; }
    .appearance-swatch { border-color: CanvasText; forced-color-adjust: none; }
    .appearance-system { border-color: CanvasText; }
  }
  @media (prefers-reduced-motion: reduce) {
    .acp-dot[data-tone="running"] { animation: none; }
  }
`;
