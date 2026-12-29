import vscodeTokens from "./vscodeTokens.css";

/** Maps the shared renderer's `--vscode-*` references onto the design tokens,
 * so the shared sheets pick up the browser palette without being edited. The
 * standalone sheet is the only consumer; the VSIX keeps its editor theme. */
export const STANDALONE_TOKENS = `
${vscodeTokens}`;
