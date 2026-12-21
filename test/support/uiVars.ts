// Test helper: resolve `var(--ui-*)` tokens against a host map.

import { VSCODE_UI_TOKENS, type UiTokenName } from "../../src/webview/uiTokens.js";

/** Replaces every `var(--ui-*)` with the host map's value. */
export const resolveUiVars = (css: string, map: Readonly<Record<UiTokenName, string>> = VSCODE_UI_TOKENS): string => {
  let out = css;
  for (let pass = 0; pass < 3; pass++) out = out.replace(/var\(--ui-([\w-]+)\)/g, (whole, name: string) => map[name as UiTokenName] ?? whole);
  return out;
};
