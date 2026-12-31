// Component layer, browser shell part: the shell's own button selectors and the shell-only
// primitives (dot, appearance swatches). The shared primitives (`.acp-btn`, icon button, chip,
// card, kbd, inputs) live in ../componentStyles.ts and load with PANEL_RULES.

import { buttonForcedColors, buttonRules, type ButtonSelectors } from "../componentStyles.js";
import shellComponents from "./components.css";

/** The shell's button selector inventory, as `:where()` lists (see buttonRules). */
const BUTTON_SELECTORS = `:where(
    #select-project, #files-toggle, #projects-toggle, #stop-chat, #new-conversation, #duplicate-tab, #attention,
    #shell-drawer-close, #catalog-retry, #agents-filter, #running-filter,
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
${shellComponents}  @media (forced-colors: active) {
    ${buttonForcedColors(SHELL_BUTTONS)}
    .acp-dot { border-color: CanvasText; forced-color-adjust: auto; }
    .appearance-swatch { border-color: CanvasText; forced-color-adjust: none; }
    .appearance-system { border-color: CanvasText; }
  }
  @media (prefers-reduced-motion: reduce) {
    .acp-dot[data-tone="running"] { animation: none; }
  }
`;
