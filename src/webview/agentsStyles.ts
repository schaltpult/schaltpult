// Full Agents-view CSS — VS Code theme
// variables ONLY (no hex literals), consumed host-side by the agents provider
// into the nonce'd CSP document; the renderer never writes a <style> element.
// Tier-1 actions are always visible; tier-2 session actions are display:none
// until hover/focus, so a resting row gives their width back to its content.

import { vscodeUiTokenBlock } from "./uiTokens.js";
import { DOCUMENT_FRAME_RESET } from "./documentFrame.js";
import paneFilter from "./paneFilter.css";
import agents from "./agents.css";

/** The filter box; the web app has one above the agents and one above the chats. */
export const PANE_FILTER_RULES = `
${paneFilter}`;

export const AGENTS_RULES = `
${agents}`;

/** The VS Code stylesheet: the `--ui-*` token block (VSCODE_UI_TOKENS), then the rules. */
export const AGENTS_STYLES = `${vscodeUiTokenBlock()}${DOCUMENT_FRAME_RESET}${AGENTS_RULES}${PANE_FILTER_RULES}`;
