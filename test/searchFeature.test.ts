// 8F5 (R-3): the search / pending-strip feature factory on the shared fake
// DOM. Search is pure presentation over a delivered snapshot, so the factory
// can be driven directly: mount listeners, open/close state, the empty-result
// render and the pending-strip projection are real behaviour.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext, type MinimalContext } from "./support/fakeDom.js";

type Search = {
  mount(): void;
  open(): void;
  close(restoreFocus?: boolean): void;
  renderResults(): void;
  renderPendingStrip(): void;
  focusAfterRootReveal(): void;
};

type Setup = {
  env: MinimalContext;
  search: Search;
  regions: Record<string, Element>;
  stack: Set<string>;
};

function make(env: MinimalContext, tag: string, id = ""): Element {
  const el = new Element(tag);
  el.id = id;
  el.ownerDocument = env.document;
  env.root.append(el);
  return el;
}

function setup(snapshot?: unknown): Setup {
  const env = minimalContext();
  const stack = new Set<string>();
  const regions = {
    runningSearch: make(env, "button", "running-search"),
    searchRow: make(env, "div", "running-search-row"),
    searchInput: make(env, "input", "running-search-input"),
    searchClose: make(env, "button", "running-search-close"),
    searchStatus: make(env, "p", "running-search-status"),
    searchResults: make(env, "section", "running-search-results"),
    running: make(env, "div", "running-region"),
    runningMount: make(env, "div", "running-mount"),
    chat: make(env, "section", "chat-region"),
    chatMount: make(env, "div", "chat-mount"),
    pendingRequests: make(env, "section", "pending-requests"),
    pendingRequestList: make(env, "ul", "pending-request-list"),
    pendingRequestsOverflow: make(env, "p", "pending-requests-overflow"),
    pendingRequestsStatus: make(env, "p", "pending-requests-status"),
  };
  const shell = { regions };
  const escapeStack = {
    open: (surface: string) => { stack.add(surface); },
    close: (surface: string) => { stack.delete(surface); },
    isOpen: (surface: string) => stack.has(surface),
  };
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "searchFeature.js"),
  ) as { createSearchFeature(ctx: Record<string, unknown>): Search };
  const search = module.createSearchFeature({
    shell,
    escapeStack,
    lastOverviewSnapshot: () => snapshot,
    connectionState: () => "connecting" as const,
    connectionIsLive: () => false,
    session: { currentChatId: undefined, currentChildId: undefined, selection: { kind: "absent" as const } },
    pendingStripFocusChatId: () => undefined,
    setPendingStripFocusChatId: (next: string | undefined) => { void next; },
    requestRootActivation: () => {},
    closeLauncher: () => {},
    postToHost: () => {},
  });
  return { env, search, regions, stack };
}

describe("search feature (compiled module via shared fakeDom)", () => {
  it("the rail toggle opens and closes the search row through the escape stack", () => {
    const { search, regions, stack, env } = setup();
    search.mount();
    regions.runningSearch.dispatch("click");
    assert.equal(regions.searchRow.hidden, false);
    assert.equal(regions.runningSearch.getAttribute("aria-expanded"), "true");
    assert.equal(stack.has("search"), true);
    assert.equal(env.document.activeElement, regions.searchInput, "opening focuses the query field");
    regions.runningSearch.dispatch("click");
    assert.equal(regions.searchRow.hidden, true);
    assert.equal(regions.runningSearch.getAttribute("aria-expanded"), "false");
    assert.equal(stack.has("search"), false);
    assert.equal(env.document.activeElement, regions.runningSearch, "closing restores the toggle");
  });

  it("typing renders the empty-result block and the cleared status", () => {
    const { search, regions } = setup();
    search.mount();
    regions.runningSearch.dispatch("click");
    regions.searchInput.value = "nothing";
    regions.searchInput.dispatch("input");
    assert.equal(regions.searchResults.hidden, false);
    assert.equal(regions.searchResults.children.length, 1);
    assert.equal(regions.searchResults.children[0]!.className, "search-empty");
    regions.searchInput.value = "";
    regions.searchInput.dispatch("input");
    assert.equal(regions.searchResults.hidden, true);
    assert.equal(regions.searchStatus.textContent, "Search cleared.");
  });

  it("search badges render N queued from the host count and omit the badge at 0", () => {
    const card = (chatId: string, queued: number) => ({
      chatId,
      title: `match ${chatId}`,
      agentDisplayName: "demo-agent",
      agentKey: "demo-agent",
      directoryLabel: "ws",
      directoryFull: "/ws",
      primary: "working",
      unread: false,
      draft: false,
      queued,
      permittedActions: [],
    });
    const { search, regions } = setup({
      overviewRev: 1,
      selection: { t: "none" },
      cards: [card("with", 2), card("none", 0)],
      counts: { open: 2 },
    });
    search.mount();
    search.open();
    regions.searchInput.value = "match";
    regions.searchInput.dispatch("input");
    const results = regions.searchResults.children;
    assert.equal(results.length, 2, "two matching search results");
    const badgeTexts = results.flatMap((result) =>
      result.find((el) => el.classList.contains("search-result-badges"))!.children
        .map((badge) => badge.textContent ?? ""));
    assert.deepEqual(badgeTexts, ["2 queued"], "only the queued result carries an N queued badge");
    assert.equal(JSON.stringify(results.map((r) => r.textContent)).includes("0 queued"), false);
    assert.equal(JSON.stringify(results.map((r) => r.textContent)).includes("Queued "), false);
  });

  it("keeps the focus in the results when a snapshot draws them again", () => {
    const card = (chatId: string) => ({
      chatId, title: `match ${chatId}`, agentDisplayName: "demo-agent", agentKey: "demo-agent", directoryLabel: "ws", directoryFull: "/ws",
      primary: "working", unread: false, draft: false, queued: 0, permittedActions: [],
    });
    const { search, regions, env } = setup({ overviewRev: 1, selection: { t: "none" }, cards: [card("a"), card("b")], counts: { open: 2 } });
    search.mount();
    search.open();
    regions.searchInput.value = "match";
    regions.searchInput.dispatch("input");
    const first = regions.searchResults.querySelectorAll("button")[0]!;
    first.focus();
    search.renderResults();
    const again = regions.searchResults.querySelectorAll("button")[0]!;
    assert.notEqual(again, first);
    assert.equal(env.document.activeElement, again);
  });
});
