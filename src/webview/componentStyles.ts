// Shared component primitives (button, icon button, chip, card, kbd, input, empty state) for
// both hosts, written against `--ui-*` tokens. The browser shell adds its own button
// selectors through `buttonRules` in standalone/components.ts: same declarations, one source.

import emptyState from "./emptyState.css";
import components from "./components.css";

export interface ButtonSelectors {
  /** Every selector that gets the base button look. */
  readonly all: string;
  readonly primary: string;
  readonly danger: string;
}

/** The chat's buttons: the `.acp-btn` primitive and the chat empty state's actions. */
const CHAT_BUTTON_SELECTORS: ButtonSelectors = {
  all: `:where(.acp-btn, [data-role="chat-empty-actions"] button)`,
  primary: `:where(.acp-btn[data-variant="primary"], [data-role="chat-empty-start"], [data-role="chat-empty-open"])`,
  danger: `:where(.acp-btn[data-variant="danger"])`,
};

/** One button definition for a selector set. Every join is a `:where()` list, so the
 * primitives only ever beat UA defaults, never a deliberate variant in its own block. */
export const buttonRules = ({ all, primary, danger }: ButtonSelectors): string => `
  ${all} {
    display: inline-flex; align-items: center; justify-content: center; gap: var(--ui-space-md);
    min-height: 32px; min-width: 32px; padding: 0 var(--ui-space-lg);
    border: 1px solid var(--ui-border); border-radius: var(--ui-radius-control);
    background: var(--ui-surface-panel); box-shadow: var(--ui-elevation-card);
    color: var(--ui-text); font-size: var(--ui-text-compact); font-weight: 500;
    line-height: var(--ui-leading-tight); cursor: pointer;
    transition: background var(--ui-duration-fast) var(--ui-ease), border-color var(--ui-duration-fast) var(--ui-ease),
      box-shadow var(--ui-duration-fast) var(--ui-ease), color var(--ui-duration-fast) var(--ui-ease);
  }
  ${all}:hover {
    background: var(--ui-surface-widget); border-color: var(--ui-border-strong);
  }
  ${all}:focus-visible {
    outline: 2px solid var(--ui-focus); outline-offset: 2px;
  }
  ${all}:disabled { cursor: default; opacity: .6; }
  ${primary} {
    background: var(--ui-accent); border-color: transparent; color: var(--ui-text-on-accent);
  }
  /* Themes without a second accent shade have accent-hover equal to accent: the inset ring
     is the non-colour hover cue. */
  ${primary}:hover {
    background: var(--ui-accent-hover);
    box-shadow: inset 0 0 0 1px var(--ui-ring-inset), var(--ui-elevation-card);
  }
  ${danger} { color: var(--ui-error); }
  ${danger}:hover { background: var(--ui-error-soft); border-color: var(--ui-error); }
`;

export const buttonForcedColors = ({ all }: ButtonSelectors): string => `
    ${all} { background: ButtonFace; border-color: ButtonBorder; color: ButtonText; forced-color-adjust: auto; }
    ${all}:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
`;

export const COMPONENT_RULES = `
  /* UA form controls never inherit type, so unstyled buttons render in the platform UI
     font. One reset restores the body tier; a shared rule that sets a family itself
     (.stderr rows) still wins on purpose. */
  :where(#app) :where(button, input, select, textarea) { font: inherit; color: inherit; }

  ${buttonRules(CHAT_BUTTON_SELECTORS)}
${components}  @media (forced-colors: active) {
    ${buttonForcedColors(CHAT_BUTTON_SELECTORS)}
    .acp-icon-btn { background: ButtonFace; border-color: ButtonBorder; color: ButtonText; forced-color-adjust: auto; }
    .acp-icon-btn:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
    .acp-chip { border-color: CanvasText; forced-color-adjust: auto; }
    .acp-card { border-color: CanvasText; forced-color-adjust: auto; }
    .acp-kbd { border-color: CanvasText; forced-color-adjust: auto; }
  }
`;

/** The chat empty state primitive (`.acp-empty`), shared with the browser's secondary
 * surfaces. The recent-project rows and the launcher stay browser-only. */
export const EMPTY_STATE_RULES = `
${emptyState}`;
