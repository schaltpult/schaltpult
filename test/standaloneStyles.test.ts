// 47-08 Task 1: objective guards for the standalone stylesheet. The shared
// renderers are written against VS Code theme tokens; the standalone host has
// no theme service, so every name they reference must be defined by
// STANDALONE_TOKENS or the text renders invisibly. Constant-level only.

import assert from "node:assert/strict";
import { STANDALONE_STYLESHEET } from "../src/webview/standaloneStyles.js";
import { STANDALONE_TOKENS } from "../src/webview/standalone/vscodeTokens.js";
import { CHAT_COMPOSER_RULES } from "../src/webview/chatStyles.js";
import { COMPONENT_RULES } from "../src/webview/componentStyles.js";
import { STANDALONE_DENSITY } from "../src/webview/standalone/density.js";
import { REFRESH_POLISH } from "../src/webview/standalone/polish.js";
import { SCALE } from "../src/webview/standalone/tokens.js";
import { BROWSER_UI_TOKENS } from "../src/webview/uiTokens.js";
import { REFRESH_SHELL, STANDALONE_SHELL_STYLES } from "../src/webview/standalone/shell.js";
import { PANEL_RULES, PANEL_STYLES } from "../src/webview/styles.js";
import { OVERVIEW_STYLES } from "../src/webview/overviewStyles.js";
import { AGENTS_STYLES } from "../src/webview/agentsStyles.js";

const tokenRefs = (css: string): string[] =>
  [...css.matchAll(/var\(\s*(--vscode-[A-Za-z0-9-]+)/g)].map(match => match[1]!);

const tokenDefinitions = (css: string): Set<string> =>
  new Set([...css.matchAll(/(--(?:vscode|shell)-[A-Za-z0-9-]+)\s*:/g)].map(match => match[1]!));

const sharedSources: Array<[string, string]> = [
  ["PANEL_STYLES", PANEL_STYLES],
  ["OVERVIEW_STYLES", OVERVIEW_STYLES],
  ["AGENTS_STYLES", AGENTS_STYLES],
];

describe("standalone stylesheet token resolution", () => {
  const definitions = tokenDefinitions(STANDALONE_TOKENS);

  for (const [name, css] of sharedSources) {
    it(`resolves every var(--vscode-*) referenced by ${name}`, () => {
      const missing = [...new Set(tokenRefs(css))].filter(token => !definitions.has(token));
      assert.deepEqual(missing, [], `${name} references undefined tokens: ${missing.join(", ")}`);
    });
  }
});

describe("standalone stylesheet composition", () => {
  it("gives the page no height behind the browser's bars", () => {
    assert.deepEqual([...STANDALONE_STYLESHEET.matchAll(/min-height:[^;}]*[0-9]vh/g)].map(match => match[0]), []);
    // `height: 100%` on the root follows the layout viewport, which keeps the
    // space behind mobile browser bars too; the document then scrolls the shell
    // (header included) although #app fits the visible viewport.
    const rootHeights = [...STANDALONE_STYLESHEET.matchAll(/html,\s*body\s*\{\s*height:\s*([^;]+);/g)].map(match => match[1]);
    assert.equal(rootHeights.at(-1), "100dvh");
  });

  it("places the shell body padding reset after the PANEL_STYLES body gutter", () => {
    const reset = "html body:has(#app[data-shell]) { padding: 0;";
    const resetAt = STANDALONE_STYLESHEET.indexOf(reset);
    const gutterAt = STANDALONE_STYLESHEET.indexOf("padding: var(--ui-space-md) var(--ui-space-lg);");
    assert.ok(gutterAt >= 0, "PANEL_STYLES body gutter not found");
    assert.ok(resetAt > gutterAt, "shell body reset must override the standalone gutter");
  });
});

describe("standalone stylesheet visual contract markers", () => {
  const shell = `${STANDALONE_SHELL_STYLES}${STANDALONE_STYLESHEET.slice(
    STANDALONE_STYLESHEET.indexOf(STANDALONE_SHELL_STYLES) + STANDALONE_SHELL_STYLES.length,
  )}`;

  it("carries the component layer's forced-colors mapping", () => {
    // Stage 2.6: buttons wear the system button colours, chips and dots keep a
    // CanvasText boundary, and focus stays Highlight.
    assert.match(shell, /background: ButtonFace; border-color: ButtonBorder; color: ButtonText;/);
    assert.match(shell, /\.acp-dot \{ border-color: CanvasText;/);
    assert.match(COMPONENT_RULES, /\.acp-chip \{ border-color: CanvasText;/);
    assert.match(COMPONENT_RULES, /\.acp-icon-btn:focus-visible \{ outline: 2px solid Highlight;/);
  });

  it("uses only the 400/500/600 weight scale", () => {
    // Single-value declarations only: an @font-face range (`100 900`) selects
    // the variable axis, it is not a text weight.
    const weights = [...STANDALONE_STYLESHEET.matchAll(/font-weight:\s*(\d+)\s*;/g)].map(match => Number(match[1]));
    assert.ok(weights.length > 0, "expected font-weight declarations");
    assert.deepEqual([...new Set(weights)].sort((a, b) => a - b), [400, 500, 600]);
  });
});

describe("standalone first-unseen marker styles (48-14)", () => {
  it("carries the forced-colors rules for the marker and its hairline", () => {
    assert.match(
      STANDALONE_SHELL_STYLES,
      /@media \(forced-colors: active\) \{\s*\[data-role="timeline"\] \.chat-unseen-marker \{ border-color: CanvasText; color: CanvasText; \}/,
    );
    assert.match(STANDALONE_SHELL_STYLES, /\.chat-unseen-marker \.marker-line \{ background: CanvasText; \}/);
  });
});

describe("standalone Files region styles (53-04)", () => {
  it("selects the Files layout from data-files on the shell body", () => {
    for (const mode of ["closed", "column", "takeover"]) {
      assert.ok(
        STANDALONE_SHELL_STYLES.includes(`#shell-body[data-files="${mode}"] {`),
        `missing #shell-body[data-files="${mode}"] rule`,
      );
    }
    assert.match(STANDALONE_SHELL_STYLES, /#shell-body\[data-files="takeover"\] > #chat-region \{ display: none; \}/);
    assert.match(STANDALONE_SHELL_STYLES, /#files-region\[data-hosted="true"\] #files-close \{ display: none; \}/);
  });

  it("carries the UI-SPEC §5 forced-colors Files block", () => {
    assert.match(STANDALONE_SHELL_STYLES, /#files-region, #files-head \{ border-color: CanvasText; \}/);
    assert.match(
      STANDALONE_SHELL_STYLES,
      /#files-tree \[role="treeitem"\]\[aria-selected="true"\],\s*#files-tree \[role="treeitem"\]:focus-visible(?:,\s*\.files-line\[data-requested="true"\])? \{\s*outline: 2px solid Highlight;\s*outline-offset: -2px; \}/,
    );
    assert.match(STANDALONE_SHELL_STYLES, /\.files-line\[data-requested="true"\][^{]*\{\s*outline: 2px solid Highlight;\s*outline-offset: -2px; \}/);
    assert.doesNotMatch(STANDALONE_SHELL_STYLES, /\.files-row-link/);
  });
});

describe("standalone composer layer (UI refresh stage 4)", () => {
  it("carries its own forced-colors and reduced-motion rules (INV-5)", () => {
    assert.match(CHAT_COMPOSER_RULES, /@media \(forced-colors: active\) \{[\s\S]*\.middle::before \{ display: none; \}/);
    assert.match(PANEL_RULES, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*\.acp-skeleton \{ animation: none; \}/);
    assert.match(PANEL_RULES, /@container \(max-width: 480px\) \{\s*\.composer-key-hint \{ display: none; \}/);
  });
});

describe("standalone shell layer (UI refresh stage 5)", () => {
  it("carries its own forced-colors and reduced-motion rules (INV-5)", () => {
    assert.match(REFRESH_SHELL, /@media \(forced-colors: active\) \{[\s\S]*outline: 2px solid Highlight;/);
    assert.match(REFRESH_SHELL, /\.card-state::before \{ background: CanvasText; forced-color-adjust: auto; \}/);
    assert.match(REFRESH_SHELL, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*\.card-state::before \{ animation: none; \}/);
  });
});

describe("standalone polish layer (UI refresh stage 7)", () => {
  it("keeps the palette a textContent-only modal with its own guards", () => {
    assert.match(REFRESH_POLISH, /\.palette-backdrop \{[^}]*z-index: 60;/);
    assert.match(REFRESH_POLISH, /\.palette-option mark \{ background: transparent;/);
    assert.match(REFRESH_POLISH, /@media \(forced-colors: active\) \{[\s\S]*\.palette-option\[aria-selected="true"\] \{ outline: 2px solid Highlight;/);
    assert.match(REFRESH_POLISH, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*\.palette-backdrop, \.palette \{ animation: none; \}/);
  });

  it("gives the appearance chooser a colour-free checked cue", () => {
    // The section sits directly in the drawer, so it needs its own side padding.
    assert.match(REFRESH_POLISH, /#appearance-panel, #notifications-panel, #running-groups-panel \{[^}]*padding: var\(--acp-3\) var\(--acp-4\) var\(--acp-4\);/);
    assert.match(REFRESH_POLISH, /\.appearance-choice\[aria-checked="true"\] \{[^}]*box-shadow: inset 0 0 0 1px var\(--acp-accent\)/);
    assert.match(REFRESH_POLISH, /\.appearance-choice\[aria-checked="true"\] \{ outline: 2px solid Highlight;/);
  });
});

describe("standalone density layer", () => {
  const block = (density: string): Map<string, string> => {
    const selector = `:root:has(#app[data-density${density === "dense" ? "$" : ""}="${density}"]) {`;
    const at = STANDALONE_DENSITY.indexOf(selector);
    assert.ok(at >= 0, `${density} block missing`);
    const body = STANDALONE_DENSITY.slice(at + selector.length, STANDALONE_DENSITY.indexOf("}", at)).replace(/\/\*[\s\S]*?\*\//g, "");
    return new Map([...body.matchAll(/--([\w-]+): ([^;]+);/g)].map(m => [m[1]!, m[2]!] as const));
  };
  const base = new Map<string, string>([
    ...Object.entries(SCALE).map(([name, value]) => [`acp-${name}`, value] as const),
    ...Object.entries(BROWSER_UI_TOKENS).map(([name, value]) => [`ui-${name}`, value] as const),
  ]);
  const spacing = (names: Iterable<string>): string[] => [...names].filter(name => /^(acp-\d|ui-space-\w+)$/.test(name)).sort();

  it("moves every spacing token, down for Dense and up for Comfortable, and leaves Compact alone", () => {
    assert.ok(!STANDALONE_DENSITY.includes(`data-density="compact"`));
    const all = spacing(base.keys());
    for (const [density, sign] of [["extra-dense", -1], ["dense", -1], ["comfortable", 1]] as const) {
      const tokens = block(density);
      assert.deepEqual(spacing(tokens.keys()), all, density);
      for (const name of all) {
        assert.ok(Math.sign(parseFloat(tokens.get(name)!) - parseFloat(base.get(name)!)) === sign, `${density} --${name}`);
      }
    }
  });
});
