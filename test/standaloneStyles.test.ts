// 47-08 Task 1: objective guards for the standalone stylesheet. The shared
// renderers are written against VS Code theme tokens; the standalone host has
// no theme service, so every name they reference must be defined by
// STANDALONE_TOKENS or the text renders invisibly. Constant-level only.

import assert from "node:assert/strict";
import { STANDALONE_STYLESHEET } from "../src/webview/standaloneStyles.js";
import { STANDALONE_COMPONENTS } from "../src/webview/standalone/components.js";
import { STANDALONE_DESIGN_TOKENS, STANDALONE_TOKENS } from "../src/webview/standalone/tokens.js";
import { CHAT_COMPOSER_RULES, CHAT_TRANSCRIPT_RULES } from "../src/webview/chatStyles.js";
import { COMPONENT_RULES } from "../src/webview/componentStyles.js";
import { REFRESH_POLISH } from "../src/webview/standalone/polish.js";
import { REFRESH_SHELL, STANDALONE_SHELL_STYLES } from "../src/webview/standalone/shell.js";
import { REFRESH_SURFACES } from "../src/webview/standalone/surfaces.js";
import { PANEL_RULES, PANEL_STYLES } from "../src/webview/styles.js";
import { OVERVIEW_RULES, OVERVIEW_STYLES } from "../src/webview/overviewStyles.js";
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

// UI-SPEC §5: names the shared CSS already referenced but the standalone sheet
// had not mapped before the full shell pass.
const SPEC_TOKENS = [
  "--vscode-sideBar-background",
  "--vscode-editorWarning-foreground",
  "--vscode-charts-yellow",
  "--vscode-editorError-foreground",
  "--vscode-errorForeground",
  "--vscode-testing-iconPassed",
  "--vscode-testing-iconFailed",
  "--vscode-activityBarBadge-background",
  "--vscode-menu-background",
  "--vscode-widget-shadow",
];

// UI-SPEC §3: shell geometry lives in the token block, never as per-rule magic numbers.
const SHELL_LAYOUT_TOKENS = [
  "--shell-header-height",
  "--shell-rail-width",
  "--shell-rail-min",
  "--shell-rail-max",
  "--shell-region-min",
  "--shell-separator-size",
  "--shell-strip-width",
  "--shell-chat-min",
  "--shell-drawer-width",
  "--shell-badge-radius",
  "--shell-scrim",
  // 53-04: the Files column geometry tokens.
  "--shell-files-width",
  "--shell-files-min",
  "--shell-files-max",
  "--shell-files-tree-max",
];

describe("standalone stylesheet token resolution", () => {
  const definitions = tokenDefinitions(STANDALONE_TOKENS);

  it("defines at least one token (sanity check on the extractor)", () => {
    assert.ok(definitions.size > 20, `expected many tokens, found ${definitions.size}`);
  });

  for (const [name, css] of sharedSources) {
    it(`resolves every var(--vscode-*) referenced by ${name}`, () => {
      const missing = [...new Set(tokenRefs(css))].filter(token => !definitions.has(token));
      assert.deepEqual(missing, [], `${name} references undefined tokens: ${missing.join(", ")}`);
    });
  }

  it("defines the ten UI-SPEC §5 tokens", () => {
    const missing = SPEC_TOKENS.filter(token => !definitions.has(token));
    assert.deepEqual(missing, [], `missing UI-SPEC §5 tokens: ${missing.join(", ")}`);
  });

  it("defines the UI-SPEC §3 shell layout tokens in STANDALONE_TOKENS", () => {
    const missing = SHELL_LAYOUT_TOKENS.filter(token => !definitions.has(token));
    assert.deepEqual(missing, [], `missing layout tokens: ${missing.join(", ")}`);
  });
});

describe("standalone stylesheet composition", () => {
  it("places the shell styles after PANEL_STYLES so the body reset wins", () => {
    const shellAt = STANDALONE_STYLESHEET.indexOf(STANDALONE_SHELL_STYLES);
    const panelAt = STANDALONE_STYLESHEET.indexOf(PANEL_RULES);
    assert.ok(panelAt >= 0, "PANEL_STYLES rules not found in the sheet");
    assert.ok(shellAt > panelAt, "shell styles must follow PANEL_STYLES");
  });

  it("places the shell body padding reset after the PANEL_STYLES body gutter", () => {
    const reset = "html body:has(#app[data-shell]) { padding: 0;";
    const resetAt = STANDALONE_STYLESHEET.indexOf(reset);
    const gutterAt = STANDALONE_STYLESHEET.indexOf("padding: var(--ui-space-md) var(--ui-space-lg);");
    assert.ok(gutterAt >= 0, "PANEL_STYLES body gutter not found");
    assert.ok(resetAt > gutterAt, "shell body reset must override the standalone gutter");
  });

  it("scopes the shared component CSS to its own roots", () => {
    assert.ok(STANDALONE_STYLESHEET.includes("@scope (.overview)"));
    assert.ok(STANDALONE_STYLESHEET.includes("@scope (.agents)"));
  });
});

describe("standalone stylesheet visual contract markers", () => {
  const shell = `${STANDALONE_SHELL_STYLES}${STANDALONE_STYLESHEET.slice(
    STANDALONE_STYLESHEET.indexOf(STANDALONE_SHELL_STYLES) + STANDALONE_SHELL_STYLES.length,
  )}`;

  it("carries the UI-SPEC §5 forced-colors block", () => {
    assert.match(shell, /@media \(forced-colors: active\)/);
    assert.match(shell, /outline: 2px solid Highlight/);
    assert.match(shell, /border: 1px solid CanvasText/);
  });

  it("carries the component layer's forced-colors mapping", () => {
    // Stage 2.6: buttons wear the system button colours, chips and dots keep a
    // CanvasText boundary, and focus stays Highlight.
    assert.match(shell, /background: ButtonFace; border-color: ButtonBorder; color: ButtonText;/);
    assert.match(shell, /\.acp-dot \{ border-color: CanvasText;/);
    assert.match(COMPONENT_RULES, /\.acp-chip \{ border-color: CanvasText;/);
    assert.match(COMPONENT_RULES, /\.acp-icon-btn:focus-visible \{ outline: 2px solid Highlight;/);
  });

  it("carries the UI-SPEC §16.5 reduced-motion block", () => {
    assert.match(shell, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(shell, /animation: none !important/);
    // Stage 7.4: the palette is the one animated surface outside #app, so its
    // entry motion carries its own guard.
    assert.match(shell, /animation: acp-palette-pop var\(--acp-med\) var\(--acp-ease\)/);
    assert.match(shell, /\.palette-backdrop, \.palette \{ animation: none; \}/);
  });

  it("uses only the 400/500/600 weight scale", () => {
    // Single-value declarations only: an @font-face range (`100 900`) selects
    // the variable axis, it is not a text weight.
    const weights = [...STANDALONE_STYLESHEET.matchAll(/font-weight:\s*(\d+)\s*;/g)].map(match => Number(match[1]));
    assert.ok(weights.length > 0, "expected font-weight declarations");
    assert.deepEqual([...new Set(weights)].sort((a, b) => a - b), [400, 500, 600]);
  });

  it("no longer declares the removed UI-SPEC §8.1 notice region", () => {
    // The cross-tab region became a project message (4E); its rules are dead.
    for (const selector of ["#tab-notices", "#tab-notice-list", ".tab-notice"]) {
      assert.ok(!STANDALONE_SHELL_STYLES.includes(`${selector} {`), `${selector} rule still in the shell styles`);
    }
  });
});

describe("standalone component layer (UI refresh stage 2)", () => {
  // Everything the standalone host owns: the design tokens, the remap, the
  // shell styles and the component layer. The shared sheets are composed in
  // between and stay frozen (INV-1).
  const owned = `${STANDALONE_DESIGN_TOKENS}${STANDALONE_TOKENS}${STANDALONE_SHELL_STYLES}${
    STANDALONE_STYLESHEET.slice(
      STANDALONE_STYLESHEET.indexOf(STANDALONE_SHELL_STYLES) + STANDALONE_SHELL_STYLES.length,
      STANDALONE_STYLESHEET.indexOf(STANDALONE_COMPONENTS),
    )}${STANDALONE_COMPONENTS}`;

  it("carries the chat layers in the shared rules and ends with the browser's refreshed layers", () => {
    assert.ok(STANDALONE_COMPONENTS.length > 0);
    assert.ok(STANDALONE_STYLESHEET.endsWith(`${REFRESH_SHELL}${REFRESH_SURFACES}${REFRESH_POLISH}`), "the refreshed layers must be the tail");
    // The visually hidden Projects link stays focusable, so focus must reveal it.
    assert.match(REFRESH_SURFACES, /#projects-link:focus-visible \{[^}]*position: static;/);
    // One chat stylesheet: components, empty state, transcript and composer all live in PANEL_RULES, in that order.
    const at = (part: string): number => PANEL_RULES.indexOf(part);
    assert.ok(at(COMPONENT_RULES) >= 0 && at(CHAT_TRANSCRIPT_RULES) > at(COMPONENT_RULES) && at(CHAT_COMPOSER_RULES) > at(CHAT_TRANSCRIPT_RULES), "chat layers in the shared rules");
    assert.ok(
      STANDALONE_STYLESHEET.indexOf(STANDALONE_COMPONENTS) < STANDALONE_STYLESHEET.indexOf(REFRESH_SHELL) &&
        STANDALONE_STYLESHEET.indexOf(REFRESH_SHELL) < STANDALONE_STYLESHEET.indexOf(REFRESH_SURFACES),
      "the shell component layer precedes the refreshed shell layers",
    );
    assert.doesNotMatch(PANEL_RULES, /data-presentation="refreshed"\]\s*\{/, "no gated chat rule left in the shared chat layers' selectors");
  });

  it("joins the legacy controls through one zero-specificity list", () => {
    for (const selector of ["#select-project", "#files-toggle", "#recents .forget-project",
      "#settings-notice button", ".failed-work-recover"]) {
      assert.ok(STANDALONE_COMPONENTS.includes(selector), `${selector} missing from the component list`);
    }
    // A bare id rule would out-specify every shared rule again.
    assert.doesNotMatch(STANDALONE_COMPONENTS, /(^|\n)\s*#select-project\s*\{/);
  });

  it("keeps the 32px target floor and the token radii", () => {
    assert.match(STANDALONE_COMPONENTS, /min-height: 32px; min-width: 32px;/);
    assert.match(STANDALONE_COMPONENTS, /border-radius: var\(--ui-radius-control\)/);
  });

  it("gives the primary hover a non-colour cue", () => {
    // Latte and the round-2 themes have one accent shade; the inset ring is the cue.
    assert.match(STANDALONE_COMPONENTS, /inset 0 0 0 1px var\(--ui-ring-inset\)/);
    assert.match(STANDALONE_DESIGN_TOKENS, /--acp-ring-inset: rgb\(17 17 27 \/ \.35\);/);
  });

  it("defines one input rule and the tabular-numeral utility", () => {
    assert.ok(COMPONENT_RULES.includes(":where(#app) :where(input:not("));
    assert.match(COMPONENT_RULES, /\.tnum \{ font-variant-numeric: tabular-nums; \}/);
    assert.match(COMPONENT_RULES, /\[data-role='status-bar'\] \.status-stats \{ font-variant-numeric: tabular-nums; \}/);
  });

  it("leaves no 3px radius and no duplicated 32px button padding behind", () => {
    assert.doesNotMatch(owned, /border-radius: 3px/);
    assert.doesNotMatch(owned, /min-height: 32px; padding: 4px 12px/);
  });
});

describe("standalone first-unseen marker styles (48-14)", () => {
  // First occurrence of a rule's declaration block (the base rule; the
  // forced-colors copy follows later in the same sheet).
  const ruleBody = (css: string, selector: string): string => {
    const at = css.indexOf(`${selector} {`);
    assert.ok(at >= 0, `${selector} rule missing from the shell styles`);
    return css.slice(at + selector.length + 1, css.indexOf("}", at));
  };

  const base = ruleBody(STANDALONE_SHELL_STYLES, `[data-role="timeline"] .chat-unseen-marker`);

  it("scopes the marker to the transcript and styles it per UI-SPEC §10.2", () => {
    for (const decl of [
      "display: flex;",
      "align-items: center;",
      "gap: var(--acp-2);",
      "margin: var(--acp-2) 0;",
      "color: var(--vscode-descriptionForeground);",
      "font-size: 12px;",
      "line-height: 1.4;",
    ]) {
      assert.ok(base.includes(decl), `missing ${decl}`);
    }
    const markerSelectors = [...STANDALONE_SHELL_STYLES.matchAll(/([^{}]+)\{/g)]
      .map((match) => match[1]!.replace(/\/\*[\s\S]*?\*\//g, "").trim())
      .filter((selector) => selector.includes(".chat-unseen-marker"));
    assert.ok(markerSelectors.length >= 4, "expected the marker base and forced-colors rules");
    for (const selector of markerSelectors) {
      assert.ok(
        selector.startsWith(`[data-role="timeline"] .chat-unseen-marker`)
          || selector.startsWith(".chat-unseen-marker "),
        `unscoped marker rule: ${selector}`,
      );
    }
  });

  it("is an in-flow block: no sticky/absolute/fixed, no motion, no truncation", () => {
    assert.doesNotMatch(base, /position:\s*(sticky|absolute|fixed)/);
    for (const match of base.matchAll(/position:\s*([^;]+);/g)) {
      assert.equal(match[1]!.trim(), "static", "the only allowed position is static");
    }
    assert.doesNotMatch(base, /(animation|transition):/);
    assert.doesNotMatch(base, /text-overflow|white-space|overflow:\s*hidden/);
    assert.doesNotMatch(base, /(^|[^-])width:/, "no fixed width — the text wraps");
  });

  it("draws the hairline from the panel border token", () => {
    const line = ruleBody(STANDALONE_SHELL_STYLES, ".chat-unseen-marker .marker-line");
    assert.ok(line.includes("flex: 1 1 auto;"));
    assert.ok(line.includes("height: 1px;"));
    assert.ok(line.includes("background: var(--vscode-panel-border);"));
  });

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

  it("declares the region, separator hairline and one-rule-per-mode boundaries", () => {
    assert.match(STANDALONE_SHELL_STYLES, /#files-region \{ display: flex; flex-direction: column;/);
    assert.match(STANDALONE_SHELL_STYLES, /#files-resize::after \{[^}]*width: 1px;/);
    assert.match(STANDALONE_SHELL_STYLES, /#shell-body\[data-files="takeover"\] > #files-region \{ border-left: 1px solid var\(--vscode-panel-border\); \}/);
  });

  it("aligns gutter numbers with the 21px file lines and hides the gutter in wrap mode (53-WR-06)", () => {
    assert.match(STANDALONE_SHELL_STYLES, /\.files-gutter \{[^}]*line-height: 21px;/);
    assert.match(STANDALONE_SHELL_STYLES, /#files-content-scroll\[data-wrap="true"\] \.files-gutter \{ display: none; \}/);
  });

  it("stacks an expanded group on its own line inside the tree row (53 gap 1)", () => {
    assert.match(STANDALONE_SHELL_STYLES, /#files-tree \[role="treeitem"\] \{[^}]*flex-wrap: wrap;/);
    assert.match(
      STANDALONE_SHELL_STYLES,
      /#files-tree \[role="treeitem"\] > \[role="group"\] \{[^}]*flex: 1 0 100%;/,
    );
    assert.match(
      STANDALONE_SHELL_STYLES,
      /#files-tree \[role="treeitem"\] > \[role="group"\] \{[^}]*box-sizing: border-box;/,
    );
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
  it("carries the composer card in the shared chat rules", () => {
    for (const selector of ['.composer textarea', '.composer .composer-actions']) {
      assert.ok(CHAT_COMPOSER_RULES.includes(selector), `${selector} missing from the composer layer`);
    }
    // Step 5: the toolbar's status bar, the meter and the key hint style
    // elements only the refreshed presentation builds, so they live in the
    // shared sheet without the gate.
    for (const selector of ['.composer [data-role="status-bar"]', ".composer .ctx-meter"]) {
      assert.ok(PANEL_RULES.includes(selector), `${selector} missing from the shared rules`);
    }
    assert.match(PANEL_RULES, /\.composer-key-hint \{[^}]*color: var\(--ui-text-subtle\);/);
    assert.match(PANEL_RULES, /\.composer-key-hint \.acp-kbd \{/);
    assert.match(PANEL_RULES, /\.composer-key-hint\[hidden\] \{ display: none; \}/);
    assert.match(CHAT_COMPOSER_RULES, /\.middle > \[data-role="timeline"\] \{[^}]*padding-block-end: var\(--ui-space-xs\);/);
  });

  it("carries its own forced-colors and reduced-motion rules (INV-5)", () => {
    assert.match(CHAT_COMPOSER_RULES, /@media \(forced-colors: active\) \{[\s\S]*\.middle::before \{ display: none; \}/);
    assert.match(PANEL_RULES, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*\.acp-skeleton \{ animation: none; \}/);
    assert.match(PANEL_RULES, /@container \(max-width: 480px\) \{\s*\.composer-key-hint \{ display: none; \}/);
  });
});

describe("standalone shell layer (UI refresh stage 5)", () => {
  it("restyles the shared rail cards inside their own scope", () => {
    assert.match(REFRESH_SHELL, /@scope \(\.overview\) \{/);
    assert.match(OVERVIEW_RULES, /\.card\.selected \{[^}]*background: var\(--ui-selected-neutral\);/);
    assert.match(OVERVIEW_RULES, /\.card\.selected \{[^}]*box-shadow: inset 2px 0 0 var\(--ui-selected-edge\);/);
    // The empty-state node is moved to the top; with no text it must take no space.
    assert.match(REFRESH_SHELL, /\.overview-empty:empty \{ display: none; \}/);
    // Every primary state keeps a plain dot; the state word stays as text (D-32).
    for (const state of ["needs-input", "sign-in-required", "crashed", "error", "working", "ready"]) {
      assert.ok(
        OVERVIEW_RULES.includes(`.card-state[data-primary="${state}"]::before`),
        `missing the ${state} status dot`,
      );
    }
  });

  it("keeps one chat title and leaves the banner controls reachable", () => {
    assert.match(REFRESH_SHELL, /@scope \(\.chat-mount\) \{/);
    assert.match(REFRESH_SHELL, /\.banner \.banner-title-text \{ display: none; \}/);
    assert.match(REFRESH_SHELL, /\.banner \.view-menu-toggle \{[^}]*border: 1px solid var\(--acp-border\);/);
    assert.match(REFRESH_SHELL, /\.banner \.banner-sub \{[^}]*color: var\(--acp-text-3\);/);
  });

  it("carries its own forced-colors and reduced-motion rules (INV-5)", () => {
    assert.match(REFRESH_SHELL, /@media \(forced-colors: active\) \{[\s\S]*outline: 2px solid Highlight;/);
    assert.match(REFRESH_SHELL, /\.card-state::before \{ background: CanvasText; forced-color-adjust: auto; \}/);
    assert.match(REFRESH_SHELL, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*\.card-state::before \{ animation: none; \}/);
  });
});

describe("standalone polish layer (UI refresh stage 7)", () => {
  // 7.2: compact is the shipped geometry. Both density knobs therefore have to
  // be zero there, and every consuming rule has to calc() over its compact
  // base — a bare var() would move the floor.
  const ruleBody = (selector: string): string => {
    const at = REFRESH_POLISH.indexOf(`${selector} {`);
    assert.ok(at >= 0, `${selector} rule missing from the polish layer`);
    return REFRESH_POLISH.slice(at + selector.length + 1, REFRESH_POLISH.indexOf("}", at));
  };

  it("makes compact contribute no space and comfortable only add it", () => {
    const compact = ruleBody(`#app[data-density="compact"]`);
    assert.ok(compact.includes("--acp-row-y: 0px;"));
    assert.ok(compact.includes("--acp-gap: 0px;"));
    const comfortable = ruleBody(`#app[data-density="comfortable"]`);
    assert.match(comfortable, /--acp-row-y: [1-9][0-9]*px;/);
    assert.match(comfortable, /--acp-gap: [1-9][0-9]*px;/);
  });

  it("consumes both knobs on the refreshed rows, cards and gaps", () => {
    assert.match(CHAT_TRANSCRIPT_RULES, /padding: var\(--ui-row-pad-y\) var\(--ui-space-lg\);/);
    assert.match(REFRESH_SHELL, /\.card \{\s*padding: calc\(var\(--acp-2\) \+ var\(--acp-row-y\)\)/);
    assert.match(REFRESH_SHELL, /\.overview-list \{ gap: calc\(var\(--acp-1\) \+ var\(--acp-gap\)\); \}/);
    assert.match(STANDALONE_STYLESHEET, /#recents \{[^}]*gap: calc\(var\(--acp-2\) \+ var\(--acp-gap\)\);/);
    assert.match(STANDALONE_STYLESHEET, /#recents li\[data-project-id\] \{[^}]*padding: calc\(var\(--acp-3\) \+ var\(--acp-row-y\)\);/);
  });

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
