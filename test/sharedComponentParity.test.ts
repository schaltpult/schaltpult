// 47-02: host-parity proof for the shared components. The native webview entry
// (fused acquireVsCodeApi + window listener, #app mount) and the host adapter
// (mountOverviewView/mountAgentsView inside an explicit root) must render
// byte-identical serialized trees for the same snapshot. Any divergence — a
// widget dropped in one path, a mark renamed in one path — fails immediately.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";
import type { CardSummary, OverviewSnapshot } from "../src/agentOverview/contract.js";
import { agentsRenderer, loadWebviewModule, minimalContext, overviewRenderer, serializeTree, type Element } from "./support/fakeDom.js";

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

const overviewSnapshot: OverviewSnapshot = {
  overviewRev: 3,
  selection: { t: "conversation", chatId: "b" },
  cards: [
    card("a", { title: "Refactor", unread: true }),
    card("b", { primary: "needs-input", draft: true, detail: "1 question" }),
  ],
  counts: { open: 2, working: 1, needsInput: 1 },
};

const agentsSnapshot: AgentsSnapshot = {
  rev: 3,
  focusedRowId: "agent:claude",
  rows: [
    { id: "agent:claude", type: "agent", level: 1, label: "Claude", expanded: true, agentName: "claude" } as AgentsRowView,
    {
      id: "session:claude:/ws:s1", type: "session", level: 2, label: "Refactor",
      source: "local", agentName: "claude", cwd: "/ws", sessionId: "s1",
    } as AgentsRowView,
  ],
  permittedActions: ["toggle-expand"],
};

describe("shared component host parity", () => {
  it("overview: the native entry and the host adapter render byte-identical trees", () => {
    const native = overviewRenderer();
    native.receive({ t: "overview", snapshot: overviewSnapshot });
    const nativeView = native.root.children[0];
    assert.ok(nativeView, "native entry mounted the component under #app");

    const ctx = minimalContext();
    const mount = loadWebviewModule(ctx.context, resolve(__dirname, "../src/webview/overviewMount.js")) as {
      mountOverviewView(args: {
        root: Element;
        bridge: { post(intent: unknown): void; subscribe(l: (s: OverviewSnapshot) => void): () => void; ready(): void };
        layout?: "default" | "compact";
      }): { view: { update(s: OverviewSnapshot): void }; dispose(): void };
    };
    const root = ctx.mountPoint("overview-parity");
    const mounted = mount.mountOverviewView({
      root,
      bridge: { post: () => undefined, subscribe: () => () => undefined, ready: () => undefined },
      layout: "compact",
    });
    mounted.view.update(overviewSnapshot);

    assert.equal(serializeTree(root.children[0]!), serializeTree(nativeView));
    mounted.dispose();
  });

  it("agents: the native entry and the host adapter render byte-identical trees", () => {
    const native = agentsRenderer();
    native.receive({ t: "agents", snapshot: agentsSnapshot });
    const nativeView = native.root.children[0];
    assert.ok(nativeView, "native entry mounted the component under #app");

    const ctx = minimalContext();
    const mount = loadWebviewModule(ctx.context, resolve(__dirname, "../src/webview/agentsMount.js")) as {
      mountAgentsView(args: {
        root: Element;
        bridge: { post(intent: unknown): void; subscribe(l: (s: AgentsSnapshot) => void): () => void; ready(): void };
      }): { view: { update(s: AgentsSnapshot): void }; dispose(): void };
    };
    const root = ctx.mountPoint("agents-parity");
    const mounted = mount.mountAgentsView({ root, bridge: { post: () => undefined, subscribe: () => () => undefined, ready: () => undefined } });
    mounted.view.update(agentsSnapshot);

    assert.equal(serializeTree(root.children[0]!), serializeTree(nativeView));
    mounted.dispose();
  });

  it("agents: the browser-only source-scope chip renders identically in both mounts", () => {
    const scopedSnapshot: AgentsSnapshot = {
      ...agentsSnapshot,
      rows: [
        { ...agentsSnapshot.rows[0]!, scopeLabel: "Global" },
        agentsSnapshot.rows[1]!,
      ],
    };
    const native = agentsRenderer();
    native.receive({ t: "agents", snapshot: scopedSnapshot });
    const nativeView = native.root.children[0];
    assert.ok(nativeView, "native entry mounted the component under #app");
    assert.equal(native.root.querySelector(".row-scope")?.textContent, "Global");

    const ctx = minimalContext();
    const mount = loadWebviewModule(ctx.context, resolve(__dirname, "../src/webview/agentsMount.js")) as {
      mountAgentsView(args: {
        root: Element;
        bridge: { post(intent: unknown): void; subscribe(l: (s: AgentsSnapshot) => void): () => void; ready(): void };
      }): { view: { update(s: AgentsSnapshot): void }; dispose(): void };
    };
    const root = ctx.mountPoint("agents-parity");
    const mounted = mount.mountAgentsView({ root, bridge: { post: () => undefined, subscribe: () => () => undefined, ready: () => undefined } });
    mounted.view.update(scopedSnapshot);

    assert.equal(serializeTree(root.children[0]!), serializeTree(nativeView));
    mounted.dispose();
  });
});
