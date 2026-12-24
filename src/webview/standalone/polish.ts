// Polish layer: appearance controls, command palette, density and motion.
// Split from standaloneStyles.ts, which composes the sheet.

/** Polish. Per-browser appearance (theme toggle, density),
 * the command palette and the new micro-motion. Appended last; every rule is
 * standalone-only. The palette lives outside `#app`, so it carries its own
 * reset, forced-colors and reduced-motion rules. */
export const REFRESH_POLISH = `
  /* 7.2: the two density knobs. Compact is the default and adds nothing, so
     every geometry floor shipped so far stays exact; Comfortable only adds
     space on top (the consuming rules calc() over their compact base). */
  :root { --acp-row-y: 0px; --acp-gap: 0px; }
  #app[data-density="compact"] { --acp-row-y: 0px; --acp-gap: 0px; --ui-row-pad-y: var(--acp-row-y); }
  #app[data-density="comfortable"] { --acp-row-y: 4px; --acp-gap: 4px; --ui-row-pad-y: var(--acp-row-y); }

  /* 7.1/7.2: the Appearance section of the Settings drawer. Client-only
     presentation state, so it is not part of #settings-list. */
  .notifications-choice, .running-groups-choice { display: flex; align-items: center; gap: var(--acp-2); font-size: var(--acp-text-md); }
  #appearance-panel, #notifications-panel, #running-groups-panel {
    display: flex; flex-direction: column; gap: var(--acp-2);
    padding: var(--acp-3) var(--acp-4) var(--acp-4); border-top: 1px solid var(--acp-border);
  }
  #appearance-panel h3, #notifications-panel h3, #running-groups-panel h3 {
    margin: 0; font-size: var(--acp-text-lg); font-weight: 600;
    line-height: var(--acp-leading-tight); color: var(--acp-text);
  }
  #appearance-theme, #appearance-density { display: flex; flex-wrap: wrap; gap: var(--acp-2); }
  .appearance-choice {
    display: inline-flex; flex-direction: column; align-items: flex-start; gap: 2px;
    min-width: 132px; min-height: 44px; flex: 0 1 auto;
    padding: var(--acp-2) var(--acp-3);
    border: 1px solid var(--acp-border); border-radius: var(--acp-radius-md);
    background: var(--acp-surface); color: var(--acp-text);
    font-family: var(--acp-font-sans); text-align: start; cursor: pointer;
  }
  .appearance-choice:hover { background: var(--acp-surface-2); border-color: var(--acp-border-strong); }
  .appearance-choice[aria-checked="true"] {
    border-color: var(--acp-accent);
    box-shadow: inset 0 0 0 1px var(--acp-accent), var(--acp-shadow-1);
  }
  .appearance-choice:focus-visible, .palette-input:focus-visible { outline: 2px solid var(--acp-focus);
    outline-offset: 2px; }
  .appearance-choice-label { font-size: var(--acp-text-md); font-weight: 600; line-height: var(--acp-leading-tight); }
  .appearance-choice-detail { font-size: var(--acp-text-xs); color: var(--acp-text-2); }

  /* A change of project keeps the old picture until the new one is there, and
     then shows it at once. */
  ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation: none; }

  /* 7.3: the command palette. It is a body-level modal above the drawer
     (z-index 30) and reuses the drawer scrim token. */
  .palette-backdrop {
    position: fixed; inset: 0; z-index: 60;
    display: flex; align-items: flex-start; justify-content: center;
    padding: min(12vh, 120px) var(--acp-4) var(--acp-4);
    background: var(--shell-scrim);
    animation: acp-palette-fade var(--acp-fast) var(--acp-ease);
  }
  .palette-backdrop[hidden] { display: none; }
  .palette {
    display: flex; flex-direction: column; gap: var(--acp-2);
    width: min(560px, 100%); max-height: 70vh;
    padding: var(--acp-3);
    border: 1px solid var(--acp-border-strong); border-radius: var(--acp-radius-lg);
    background: var(--acp-surface); box-shadow: var(--acp-shadow-3);
    color: var(--acp-text);
    animation: acp-palette-pop var(--acp-med) var(--acp-ease);
  }
  .palette-input {
    min-height: 40px; width: 100%; box-sizing: border-box; padding: 0 var(--acp-3);
    border: 1px solid var(--acp-border); border-radius: var(--acp-radius-sm);
    background: var(--acp-surface-2); color: var(--acp-text);
    font-family: var(--acp-font-sans); font-size: var(--acp-text-md); line-height: var(--acp-leading);
  }
  .palette-input::placeholder { color: var(--acp-text-3); }
  .palette-list {
    list-style: none; margin: 0; padding: 0; min-height: 0;
    overflow-y: auto; display: flex; flex-direction: column; gap: 2px;
  }
  .palette-option {
    display: grid; grid-template-columns: minmax(0, 1fr) auto;
    gap: 0 var(--acp-2); align-items: center;
    min-height: 32px; padding: var(--acp-2) var(--acp-3);
    border-radius: var(--acp-radius-sm); cursor: pointer;
  }
  .palette-option:hover { background: var(--acp-surface-2); }
  .palette-option[aria-selected="true"] {
    background: var(--acp-accent-soft); box-shadow: inset 3px 0 0 var(--acp-accent);
  }
  .palette-title {
    min-width: 0; font-size: var(--acp-text-md); font-weight: 500;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .palette-detail {
    grid-column: 1; min-width: 0; font-size: var(--acp-text-xs); color: var(--acp-text-2);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .palette-kind {
    grid-column: 2; grid-row: 1 / span 2; justify-self: end;
    font-size: var(--acp-text-xs); color: var(--acp-text-3);
  }
  .palette-option mark { background: transparent; color: var(--acp-accent-text); font-weight: 600; }
  .palette-empty {
    margin: 0; padding: var(--acp-2) var(--acp-3);
    font-size: var(--acp-text-sm); color: var(--acp-text-2);
  }
  .palette-empty[hidden] { display: none; }
  /* The list of keys, in the palette's frame. */
  .shortcuts-dialog { gap: var(--acp-3); }
  .shortcuts-head { display: flex; align-items: center; justify-content: space-between; gap: var(--acp-3); }
  .shortcuts-title { margin: 0; font-size: var(--acp-text-md); font-weight: 600; }
  .shortcuts-list { min-height: 0; overflow-y: auto; border-radius: var(--acp-radius-sm); }
  .shortcuts-list:focus-visible { outline: 2px solid var(--acp-focus); outline-offset: 1px; }
  .shortcuts-group { margin: var(--acp-3) 0 var(--acp-1); font-size: var(--acp-text-sm); font-weight: 600; color: var(--acp-text-2); }
  .shortcuts-group:first-child { margin-top: 0; }
  .shortcuts-rows { display: grid; grid-template-columns: minmax(7em, max-content) 1fr; gap: var(--acp-1) var(--acp-3); margin: 0; font-size: var(--acp-text-sm); }
  .shortcuts-rows dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
  .shortcuts-key {
    display: inline-block; padding: 0 var(--acp-2);
    border: 1px solid var(--acp-border-strong); border-radius: var(--acp-radius-sm);
    background: var(--acp-surface-2); font-family: var(--acp-font-sans); white-space: nowrap;
  }
  @keyframes acp-palette-fade { from { opacity: 0; } to { opacity: 1; } }
  @keyframes acp-palette-pop {
    from { opacity: 0; transform: translateY(-8px) scale(.98); }
    to { opacity: 1; transform: none; }
  }

  @media (forced-colors: active) {
    #appearance-panel, #notifications-panel, #running-groups-panel { border-color: CanvasText; }
    .appearance-choice { border-color: CanvasText; forced-color-adjust: auto; }
    .appearance-choice[aria-checked="true"] { outline: 2px solid Highlight; outline-offset: -2px; }
    .palette { border-color: CanvasText; }
    .palette-option[aria-selected="true"] { outline: 2px solid Highlight; outline-offset: -2px; forced-color-adjust: auto; }
    .palette-option mark { color: CanvasText; }
  }
  @media (prefers-reduced-motion: reduce) {
    .palette-backdrop, .palette { animation: none; }
  }
`;
