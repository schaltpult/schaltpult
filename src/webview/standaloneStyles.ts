// The standalone (browser) stylesheet. The shared renderer styles
// are written against VS Code theme tokens; the standalone host has no theme
// service, so this module maps those tokens to accessible neutral values and
// adds the shell-owned surfaces (project form, diagnostics, stopped work).
// Self-contained: no framework, no external fonts or assets.

import { PANEL_RULES } from "./styles.js";
import { OVERVIEW_RULES } from "./overviewStyles.js";
import { AGENTS_FILTER_RULES, AGENTS_RULES } from "./agentsStyles.js";
import { BROWSER_UI_TOKENS, uiTokenBlock } from "./uiTokens.js";
import { STANDALONE_DESIGN_TOKENS } from "./standalone/tokens.js";
import { STANDALONE_TOKENS } from "./standalone/vscodeTokens.js";
import { STANDALONE_MESSAGE_BAR } from "./standalone/messageBar.js";
import { STANDALONE_SHELL_STYLES, SHELL_STYLES, REFRESH_SHELL } from "./standalone/shell.js";
import { STANDALONE_COMPONENTS } from "./standalone/components.js";
import { REFRESH_SURFACES } from "./standalone/surfaces.js";
import { REFRESH_POLISH } from "./standalone/polish.js";
import { STANDALONE_DENSITY } from "./standalone/density.js";


const scoped = (root: string, css: string): string => `@scope (${root}) { ${css} }`;

export const STANDALONE_STYLESHEET = `${STANDALONE_DESIGN_TOKENS}${STANDALONE_TOKENS}${uiTokenBlock(BROWSER_UI_TOKENS)}${PANEL_RULES}${STANDALONE_MESSAGE_BAR}${scoped(".overview", OVERVIEW_RULES)}${scoped(".agents", AGENTS_RULES)}${AGENTS_FILTER_RULES}${STANDALONE_SHELL_STYLES}${SHELL_STYLES}${STANDALONE_COMPONENTS}${REFRESH_SHELL}${REFRESH_SURFACES}${REFRESH_POLISH}${STANDALONE_DENSITY}`;
