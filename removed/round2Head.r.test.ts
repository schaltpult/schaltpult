// Extracted from ./round2Head.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// R2-3: the chat-head projection's fast contracts — the state-chip tone map,
// the "agent · project" subtitle, the neutral End control, and the View menu's
// re-parenting/close-focus behaviour. Real rendering is round2Head.spec.ts.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { REFRESH_COMPOSER } from "../src/webview/standalone/chat.js";
import { REFRESH_SHELL } from "../src/webview/standalone/shell.js";
import { loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";

type ShellLike = {
  regions: {
    chatActions: Element;
    chatStateChip: Element;
    chatSubtitle: Element;
    viewMenu: Element;
    viewMenuBody: Element;
    viewMenuToggle: Element;
  };
  setProject(label: { name: string; path: string } | undefined): void;
  setSelection(
    selection: { t: "conversation"; chatId: string } | { t: "none" } | undefined,
    title?: string,
    scope?: { childId?: string },
  ): void;
  setChatAgent(agent: string | undefined): void;
  setChatState(stateWord: string | undefined): void;
  setViewControls(controls: Element | undefined): void;
  openViewMenu(): void;
  closeViewMenu(restoreFocus?: boolean): void;
  viewMenuOpen(): boolean;
  dispose(): void;
};

function create(): { ctx: ReturnType<typeof minimalContext>; shell: ShellLike; opened: boolean[] } {
  const ctx = minimalContext();
  const opened: boolean[] = [];
  const { createShell } = loadWebviewModule(ctx.context, resolve(__dirname, "../src/webapp/shell.js")) as {
    createShell(args: { root: Element; on: { onViewMenu?(open: boolean): void } }): ShellLike;
  };
  const shell = createShell({ root: ctx.root, on: { onViewMenu: (open: boolean) => opened.push(open) } });
  return { ctx, shell, opened };
}

const byId = (root: Element, id: string): Element | undefined => root.find(node => node.id === id);

describe("End control (R2-3 D8)", () => {
  it("is a neutral word button with no red danger styling and stays out of #chat-actions' order", () => {
    const { ctx, shell } = create();
    const stop = byId(ctx.root, "stop-chat")!;
    assert.equal(stop.textContent, "End");
    assert.equal(stop.getAttribute("aria-label"), "End conversation");
    assert.equal(stop.children.length, 1, "the neutral x icon is the only child");
    assert.equal(stop.children[0]!.tag, "svg");
    assert.equal(shell.regions.chatActions.children[0], stop);
    assert.match(REFRESH_SHELL, /#stop-chat \{ background: transparent; border-color: transparent; color: var\(--acp-text-2\);/);
    assert.ok(!/#stop-chat \{[^}]*var\(--acp-bad\)/.test(REFRESH_SHELL));
  });
});

describe("refreshed chat CSS (R2-3 F13)", () => {
  it("hides the banner rows but keeps their rules, and edges the transcript", () => {
    assert.match(REFRESH_SHELL, /\.banner \.banner-title \{ display: none; \}/);
    assert.match(REFRESH_SHELL, /\.banner \.banner-sub \{ display: none; color: var\(--acp-text-3\);/);
    assert.match(REFRESH_SHELL, /#chat-view-menu \{[^}]*background: var\(--acp-surface\);/);
    assert.match(REFRESH_COMPOSER, /\.middle > \[data-role="timeline"\] \{ border-block-start: 1px solid var\(--acp-border\); \}/);
    assert.match(REFRESH_COMPOSER, /\.middle\[data-scrolled="true"\]::before \{ opacity: 1; \}/);
  });
});
