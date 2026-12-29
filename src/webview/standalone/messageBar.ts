// Message bar (messages refactor 2A): the severity vocabulary on the browser
// palette, plus the standalone geometry the shared bar inherits.
// Composed by standaloneStyles.ts after PANEL_STYLES.

import messageBar from "./messageBar.css";

/** Semantic message colours from the theme's bad/warn/info/ok roles and their
 * soft beds. Every theme block redefines the `--acp-*` sources, so light and
 * dark palettes resolve without a per-theme `--msg-*` block. */
export const STANDALONE_MESSAGE_BAR = `
${messageBar}`;
