// 47-02: the shared Running agents (overview) component mounts through the host
// adapter with no host globals, disposes idempotently, survives rename under a
// background snapshot, and coexists with the Agents component in one document
// (one activeElement, independent roots). Uses the shared fake DOM — never a
// private stub (AGENTS.md).

import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";
import type { CardSummary, OverviewIntent, OverviewSnapshot } from "../src/agentOverview/contract.js";
import { loadWebviewModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";

type OverviewMount = {
  mountOverviewView(options: {
    root: Element;
    bridge: {
      post(intent: OverviewIntent): void;
      subscribe(listener: (snapshot: OverviewSnapshot) => void): () => void;
      ready(): void;
    };
    currentProjectDirectory?: () => string | undefined;
  }): { view: { update(snapshot: OverviewSnapshot): void; dispose(): void }; dispose(): void };
};

type AgentsMount = {
  mountAgentsView(options: {
    root: Element;
    bridge: {
      post(intent: unknown): void;
      subscribe(listener: (snapshot: AgentsSnapshot) => void): () => void;
      ready(): void;
    };
  }): { view: { update(snapshot: AgentsSnapshot): void; dispose(): void }; dispose(): void };
};

const overviewMountModule = (ctx: ReturnType<typeof minimalContext>): OverviewMount =>
  loadWebviewModule(ctx.context, resolve(__dirname, "../src/webview/overviewMount.js")) as OverviewMount;

const agentsMountModule = (ctx: ReturnType<typeof minimalContext>): AgentsMount =>
  loadWebviewModule(ctx.context, resolve(__dirname, "../src/webview/agentsMount.js")) as AgentsMount;

function card(chatId: string, extra: Partial<CardSummary> = {}): CardSummary {
  return {
    chatId,
    title: `Conversation ${chatId}`,
    agentDisplayName: "demo-agent",
    agentKey: "demo-agent",
    directoryLabel: "ws",
    directoryFull: "/home/buz/code/ws",
    primary: "working",
    unread: false,
    draft: false,
    permittedActions: ["rename", "cancel-turn", "stop-and-close"],
    ...extra,
  };
}

function snapshotOf(rev: number, cards: readonly CardSummary[], extra: Partial<OverviewSnapshot> = {}): OverviewSnapshot {
  return { overviewRev: rev, selection: { t: "none" }, cards, counts: { open: cards.length }, ...extra };
}

const agentRow: AgentsRowView = {
  id: "agent:claude", type: "agent", level: 1, label: "Claude",
  expanded: false, agentName: "claude",
};

function overviewHarness() {
  const listeners: Array<(snapshot: OverviewSnapshot) => void> = [];
  const sent: OverviewIntent[] = [];
  let ready = 0;
  const bridge = {
    post: (intent: OverviewIntent) => { sent.push(intent); },
    subscribe: (listener: (snapshot: OverviewSnapshot) => void) => {
      listeners.push(listener);
      return () => { const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1); };
    },
    ready: () => { ready += 1; },
  };
  return {
    listeners, sent, bridge,
    get ready() { return ready; },
    emit(snapshot: OverviewSnapshot): void { for (const listener of [...listeners]) listener(snapshot); },
  };
}

function agentsHarness() {
  const listeners: Array<(snapshot: AgentsSnapshot) => void> = [];
  let ready = 0;
  const bridge = {
    post: () => undefined,
    subscribe: (listener: (snapshot: AgentsSnapshot) => void) => {
      listeners.push(listener);
      return () => { const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1); };
    },
    ready: () => { ready += 1; },
  };
  return {
    listeners,
    bridge,
    get ready() { return ready; },
    emit(snapshot: AgentsSnapshot): void { for (const listener of [...listeners]) listener(snapshot); },
  };
}

describe("overview shared component", () => {
  it("mounts into the supplied root through the adapter and renders the snapshot", () => {
    const ctx = minimalContext();
    const mount = overviewMountModule(ctx);
    const root = ctx.mountPoint("overview-mount");
    const h = overviewHarness();
    const mounted = mount.mountOverviewView({ root, bridge: h.bridge });

    assert.equal(h.ready, 1, "mount notifies ready exactly once");
    assert.ok(root.find((el) => el.classList.contains("overview")), "component root is inside the supplied mount point");
    mounted.view.update(snapshotOf(1, [card("a", { title: "Refactor" }), card("b")]));
    const rendered = root.find((el) => el.dataset.chatId === "a");
    assert.ok(rendered, "card rendered in the host root");
    assert.ok(textOf(rendered!).includes("Refactor"));
    assert.ok(root.find((el) => el.dataset.role === "overview-list"), "list uses a root-scoped data-role mark");
  });

  it("dispose is idempotent, unsubscribes once, and later snapshots change no DOM", () => {
    const ctx = minimalContext();
    const mount = overviewMountModule(ctx);
    const root = ctx.mountPoint("overview-mount");
    const h = overviewHarness();
    const mounted = mount.mountOverviewView({ root, bridge: h.bridge });
    mounted.view.update(snapshotOf(1, [card("a")]));

    mounted.dispose();
    mounted.dispose();
    assert.equal(root.children.length, 0, "the adapter removes only its own view root");
    assert.equal(h.listeners.length, 0, "the bridge subscription was released");

    mounted.view.update(snapshotOf(2, [card("a"), card("b")]));
    assert.equal(root.children.length, 0, "a snapshot after dispose changes no DOM");
  });

  it("coexists with the Agents component in one document with independent roots and one activeElement", () => {
    const ctx = minimalContext();
    const overview = overviewMountModule(ctx).mountOverviewView({
      root: ctx.mountPoint("overview-mount"), bridge: overviewHarness().bridge,
    });
    const agents = agentsMountModule(ctx).mountAgentsView({
      root: ctx.mountPoint("agents-mount"), bridge: agentsHarness().bridge,
    });

    overview.view.update(snapshotOf(1, [card("a", { title: "Refactor" })]));
    agents.view.update({ rev: 1, rows: [agentRow], focusedRowId: null });

    const overviewRoot = ctx.root.find((el) => el.dataset.role === "overview-mount")!;
    const agentsRoot = ctx.root.find((el) => el.dataset.role === "agents-mount")!;
    assert.ok(overviewRoot.find((el) => el.classList.contains("overview")));
    assert.ok(agentsRoot.find((el) => el.classList.contains("agents")));
    assert.equal(overviewRoot.querySelectorAll(".row-label").length, 0, "overview row content never leaks into agents");
    assert.equal(agentsRoot.querySelectorAll(".card").length, 0, "agents content never leaks into overview");

    const button = overviewRoot.find((el) => el.classList.contains("card-main"))!;
    button.focus();
    assert.equal(ctx.document.activeElement, button, "the shared document tracks the overview focus");
    const agentsRow = agentsRoot.find((el) => el.dataset.rowId === agentRow.id)!;
    agentsRow.focus();
    assert.equal(ctx.document.activeElement, agentsRow, "one activeElement shared, moved by the other root");

    overview.dispose();
    assert.ok(agentsRoot.find((el) => el.classList.contains("agents")), "disposing overview leaves agents mounted");
    agents.dispose();
  });

  it("the browser option drops the project label from cards in the current project", () => {
    const ctx = minimalContext();
    const mount = overviewMountModule(ctx);
    const root = ctx.mountPoint("overview-current-project");
    const h = overviewHarness();
    const mounted = mount.mountOverviewView({
      root,
      bridge: h.bridge,
      currentProjectDirectory: () => "/home/buz/code/ws",
    });
    mounted.view.update(snapshotOf(1, [
      card("a", { directoryLabel: "ws", directoryFull: "/home/buz/code/ws" }),
      card("b", { directoryLabel: "other", directoryFull: "/other/ws" }),
    ]));
    const agentLine = (chatId: string): string | undefined =>
      root.find((el) => el.dataset.chatId === chatId)?.find((el) => el.classList.contains("card-agent"))?.textContent;
    assert.equal(agentLine("a"), "demo-agent", "same project: agent only");
    assert.equal(agentLine("b"), "demo-agent · other", "another project keeps the label");
    mounted.view.update(snapshotOf(2, [
      card("a", { directoryLabel: "ws", directoryFull: "/home/buz/code/ws", primary: "working" }),
      card("b", { directoryLabel: "other", directoryFull: "/other/ws" }),
    ]));
    assert.equal(agentLine("a"), "demo-agent", "the in-place patch keeps the project omitted");
    assert.equal(agentLine("b"), "demo-agent · other");
    mounted.dispose();
  });
});
