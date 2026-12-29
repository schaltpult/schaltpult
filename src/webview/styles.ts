// The chat panel's sheet. The rules are in .css files, imported as text (src/css.d.ts); this
// module owns their order and the host token block.

import { vscodeUiTokenBlock } from "./uiTokens.js";
import { CHAT_COMPOSER_RULES, CHAT_TRANSCRIPT_RULES } from "./chatStyles.js";
import { COMPONENT_RULES, EMPTY_STATE_RULES } from "./componentStyles.js";
import panel from "./panel.css";

/** The panel's stylesheet, injected via the nonce'd style tag in the shell. */
export const PANEL_RULES = `
${panel}  ${COMPONENT_RULES}${EMPTY_STATE_RULES}${CHAT_TRANSCRIPT_RULES}${CHAT_COMPOSER_RULES}
`;

/** The VS Code stylesheet: the `--ui-*` token block (VSCODE_UI_TOKENS), then the rules. */
export const PANEL_STYLES = `${vscodeUiTokenBlock()}${PANEL_RULES}`;
