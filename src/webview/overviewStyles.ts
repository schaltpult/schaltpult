// Overview CSS — VS Code theme variables only, one
// card column at every width, ~8px card padding, ellipsized secondary paths
// ahead of the state label, no pulsing/glow, and reduced-motion honored (no
// animation is defined; the guard keeps any future one honest). Consumed by
// the host-side overview provider, which injects it into the
// nonce'd CSP document — the renderer never writes a <style> element.

import { vscodeUiTokenBlock } from "./uiTokens.js";
import { DOCUMENT_FRAME_RESET } from "./documentFrame.js";
import overview from "./overview.css";

export const OVERVIEW_RULES = `
${overview}`;

/** The VS Code stylesheet: the `--ui-*` token block (VSCODE_UI_TOKENS), then the rules. */
export const OVERVIEW_STYLES = `${vscodeUiTokenBlock()}${DOCUMENT_FRAME_RESET}${OVERVIEW_RULES}`;
