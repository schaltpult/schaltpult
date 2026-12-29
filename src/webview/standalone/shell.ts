// Standalone shell layers: page frame, shell regions and the refreshed chrome.
// Split from standaloneStyles.ts, which composes the sheet.

import shellFrame from "./shellFrame.css";
import shellRegions from "./shellRegions.css";
import shellRefresh from "./shellRefresh.css";

/** Shell-owned surfaces (outside `.chat-mount`): launcher, diagnostics, and
 * the stopped-work section. Keyboard targets meet the 24px minimum. */
export const STANDALONE_SHELL_STYLES = `
${shellFrame}`;

/** The shell frame. Ordered last so its body reset wins
 * over PANEL_STYLES' standalone gutter; the shared component CSS is composed
 * under @scope above and never edited. */
export const SHELL_STYLES = `
${shellRegions}`;

/** The browser shell chrome — header, chat head and the
 * rail's shared cards. Every rule is standalone-only (the VSIX never loads
 * this sheet); the rail rules are scoped so they win over the frozen shared
 * OVERVIEW_STYLES without editing it. */
export const REFRESH_SHELL = `
${shellRefresh}`;
