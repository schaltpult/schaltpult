// Shared component primitives (button, icon button, chip, card, kbd, input, empty state) for
// both hosts, written against `--ui-*` tokens. The browser shell adds its own button
// selectors through `buttonRules` in standalone/components.ts: same declarations, one source.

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
  :where(.acp-btn[data-variant="ghost"]) {
    background: transparent; border-color: transparent; box-shadow: none;
  }
  :where(.acp-btn[data-variant="ghost"]):hover {
    background: var(--ui-surface-widget); border-color: var(--ui-border);
  }

  /* The icon button: a 32px square ghost whose label lives in aria-label + title. */
  .acp-icon-btn {
    display: inline-flex; align-items: center; justify-content: center;
    min-width: 32px; min-height: 32px; padding: 0; gap: 0;
    border: 1px solid transparent; border-radius: var(--ui-radius-control);
    background: transparent; color: var(--ui-text-muted); cursor: pointer;
    transition: background var(--ui-duration-fast) var(--ui-ease), color var(--ui-duration-fast) var(--ui-ease);
  }
  .acp-icon-btn:hover { background: var(--ui-surface-widget); color: var(--ui-text); }
  .acp-icon-btn:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: 2px; }

  /* Chips carry state; the word inside stays the colour-free cue. */
  .acp-chip {
    display: inline-flex; align-items: center; gap: var(--ui-space-xs);
    min-height: 20px; padding: 0 var(--ui-space-md);
    border: 1px solid var(--ui-border); border-radius: var(--ui-radius-pill);
    background: var(--ui-surface-widget); color: var(--ui-text-muted);
    font-size: var(--ui-text-xs); font-weight: 500; line-height: var(--ui-leading-tight);
    white-space: nowrap;
  }
  .acp-chip[data-tone="ok"] { background: var(--ui-success-soft); border-color: transparent; color: var(--ui-success); }
  .acp-chip[data-tone="warn"] { background: var(--ui-surface-warning); border-color: transparent; color: var(--ui-warning); }
  .acp-chip[data-tone="bad"] { background: var(--ui-error-soft); border-color: transparent; color: var(--ui-error); }
  .acp-chip[data-tone="info"] { background: var(--ui-info-soft); border-color: transparent; color: var(--ui-info); }
  .acp-chip[data-tone="accent"] { background: var(--ui-accent-soft); border-color: transparent; color: var(--ui-accent-text); }

  .acp-card {
    background: var(--ui-surface-panel); border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius-card); box-shadow: var(--ui-elevation-card);
  }

  .acp-kbd {
    display: inline-flex; align-items: center; min-height: 18px; padding: 0 6px;
    border: 1px solid var(--ui-border); border-bottom-width: 2px; border-radius: 4px;
    background: var(--ui-surface-widget); color: var(--ui-text-muted);
    font-family: var(--ui-font-mono); font-size: var(--ui-text-xs); line-height: 1;
  }

  /* One input, select and textarea rule. */
  :where(#app) :where(input:not([type="checkbox"], [type="radio"]), select, textarea) {
    min-height: 32px; padding: var(--ui-space-xs) var(--ui-space-md); box-sizing: border-box;
    border: 1px solid var(--ui-border); border-radius: var(--ui-radius-control);
    background: var(--ui-surface-panel); color: var(--ui-text);
  }
  :where(#app) :where(input, select, textarea):focus-visible {
    outline: 2px solid var(--ui-focus); outline-offset: 2px;
  }

  /* The tabular-numeral utility and the status line's numeric tier. */
  .tnum { font-variant-numeric: tabular-nums; }
  [data-role='status-bar'] .status-stats { font-variant-numeric: tabular-nums; }
  @scope (.chat-mount) {
    .thought-elapsed { font-variant-numeric: tabular-nums; }
  }

  /* The queue's v2 "sent, not yet inserted" state keeps its quiet treatment. */
  .queue-item[data-state="sent"] .queue-item-state { font-size: var(--ui-text-sm); line-height: 1.4; color: var(--ui-text-subtle); }

  /* Visually hidden text: the label stays in the DOM for assistive tech and text locators. */
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

  @media (forced-colors: active) {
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
  .acp-empty {
    display: flex; flex-direction: column; align-items: flex-start;
    gap: var(--ui-space-lg); min-width: 0; color: var(--ui-text);
  }
  .acp-empty-icon {
    display: inline-flex; align-items: center; justify-content: center;
    width: 56px; height: 56px; flex: none;
    border-radius: var(--ui-radius-pill);
    background: var(--ui-accent-soft); color: var(--ui-accent-text);
  }
  .acp-empty-title {
    margin: 0; font-size: var(--ui-text-xl); font-weight: 600;
    line-height: var(--ui-leading-tight);
  }
  .acp-empty-body {
    margin: 0; max-width: 64ch; font-size: var(--ui-text-base);
    line-height: var(--ui-leading-body); color: var(--ui-text-muted); overflow-wrap: anywhere;
  }
  .acp-empty-extra { display: flex; flex-direction: column; gap: var(--ui-space-md); width: 100%; min-width: 0; }
  .acp-empty-actions { display: flex; flex-wrap: wrap; gap: var(--ui-space-md); }
  [data-role="chat-empty"] { padding: var(--ui-space-3xl); max-width: 640px; }
  [data-role="chat-empty"] .acp-empty { width: 100%; }
`;
