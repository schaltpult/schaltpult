// Message bar (messages refactor 2A): the severity vocabulary on the browser
// palette, plus the standalone geometry the shared bar inherits.
// Composed by standaloneStyles.ts after PANEL_STYLES.

/** Semantic message colours from the theme's bad/warn/info/ok roles and their
 * soft beds. Every theme block redefines the `--acp-*` sources, so light and
 * dark palettes resolve without a per-theme `--msg-*` block. */
export const STANDALONE_MESSAGE_BAR = `
  :root {
    --msg-error: var(--acp-bad);
    --msg-warning: var(--acp-warn-text);
    --msg-info: var(--acp-info);
    --msg-success: var(--acp-ok);
    --msg-error-tint: var(--acp-bad-soft);
    --msg-warning-tint: var(--acp-warn-soft);
    --msg-info-tint: var(--acp-info-soft);
    --msg-success-tint: var(--acp-ok-soft);
    --mbar-gap: var(--acp-2);
    --mbar-pad-inline: var(--acp-3);
  }
  .mbar { font-size: var(--acp-text-sm); }
  .mbar-dismiss, .mbar-toggle { min-width: 24px; }
  .mbar button { min-height: 24px; }
  /* 2D: the severity glyph on a Running row points at the bar; it never shows the message. */
  #running-region .card { position: relative; }
  .msg-pointer { position: absolute; inset-block-end: 6px; inset-inline-end: 8px; display: inline-flex; align-items: center; pointer-events: none; }
  .msg-pointer .acp-icon { display: block; flex: none; width: 14px; height: 14px; }
  .msg-pointer[data-severity="error"] { color: var(--msg-error); }
  .msg-pointer[data-severity="warning"] { color: var(--msg-warning); }
  .msg-pointer[data-severity="info"] { color: var(--msg-info); }
  .msg-pointer[data-severity="success"] { color: var(--msg-success); }
  @media (forced-colors: active) {
    .msg-pointer[data-severity] { color: CanvasText; forced-color-adjust: auto; }
  }
`;
