// The shared `--ui-*` token set: one name per meaning, both host maps cover
// every name, and every layer defines each token it uses.

import assert from "node:assert/strict";
import { AGENTS_RULES, AGENTS_STYLES } from "../src/webview/agentsStyles.js";
import { OVERVIEW_RULES, OVERVIEW_STYLES } from "../src/webview/overviewStyles.js";
import { PANEL_RULES, PANEL_STYLES } from "../src/webview/styles.js";
import { STANDALONE_STYLESHEET } from "../src/webview/standaloneStyles.js";
import { BROWSER_UI_TOKENS, UI_TOKEN_NAMES, VSCODE_UI_TOKENS, uiTokenBlock } from "../src/webview/uiTokens.js";
import { resolveUiVars } from "./support/uiVars.js";

const used = (css: string): Set<string> => new Set([...css.matchAll(/var\(--ui-([\w-]+)\)/g)].map(m => m[1]!));

describe("shared ui tokens", () => {
  it("names are unique and both host maps define exactly them", () => {
    assert.equal(new Set(UI_TOKEN_NAMES).size, UI_TOKEN_NAMES.length);
    assert.deepEqual(Object.keys(VSCODE_UI_TOKENS).sort(), [...UI_TOKEN_NAMES].sort());
    assert.deepEqual(Object.keys(BROWSER_UI_TOKENS).sort(), [...UI_TOKEN_NAMES].sort());
  });

  it("each VS Code layer defines every token its rules use", () => {
    for (const [styles, rules] of [[PANEL_STYLES, PANEL_RULES], [OVERVIEW_STYLES, OVERVIEW_RULES], [AGENTS_STYLES, AGENTS_RULES]] as const) {
      assert.ok(styles.startsWith(uiTokenBlock(VSCODE_UI_TOKENS)));
      for (const name of used(rules)) assert.ok(styles.includes(`--ui-${name}:`), `--ui-${name} defined`);
    }
  });

  it("the browser sheet defines the block once, from the browser map, and every used name", () => {
    const block = uiTokenBlock(BROWSER_UI_TOKENS);
    assert.equal(STANDALONE_STYLESHEET.split(block).length - 1, 1);
    assert.ok(!STANDALONE_STYLESHEET.includes(uiTokenBlock(VSCODE_UI_TOKENS)));
    for (const name of used(STANDALONE_STYLESHEET)) assert.ok(UI_TOKEN_NAMES.includes(name as never), `--ui-${name} is in the set`);
  });

  it("VS Code colour roles keep the theme variables; the browser maps them to --acp-*", () => {
    assert.equal(VSCODE_UI_TOKENS.text, "var(--vscode-foreground)");
    assert.equal(BROWSER_UI_TOKENS.text, "var(--acp-text)");
    assert.equal(VSCODE_UI_TOKENS["elevation-card"], "0 0 0 0 transparent", "list-safe: rules write `inset ..., var(--ui-elevation-card)`");
    assert.equal(VSCODE_UI_TOKENS["elevation-raised"], "none");
  });

  it("resolveUiVars substitutes the VS Code values", () => {
    assert.equal(resolveUiVars("padding: var(--ui-space-xs)"), "padding: 4px");
  });
});
