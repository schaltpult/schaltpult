// Extracted from ./agentsSharedComponent.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 47-01: the shared Agents component mounts through the host adapter with no
// host globals, and the host-computed permittedActions hint gates its action
// surface. Uses the shared fake DOM (never a private stub — AGENTS.md).

import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { AgentsIntent, AgentsPermittedAction, AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";
import { loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";

type Mount = {
  mountAgentsView(options: {
    root: Element;
    bridge: {
      post(intent: AgentsIntent): void;
      subscribe(listener: (snapshot: AgentsSnapshot) => void): () => void;
      ready(): void;
    };
    capabilities?: { permittedActions?: readonly AgentsPermittedAction[] };
  }): { view: { update(snapshot: AgentsSnapshot): void; dispose(): void }; dispose(): void };
};

const mountModule = (ctx: ReturnType<typeof minimalContext>): Mount =>
  loadWebviewModule(ctx.context, resolve(__dirname, "../src/webview/agentsMount.js")) as Mount;

const agentRow: AgentsRowView = {
  id: "agent:claude", type: "agent", level: 1, label: "Claude",
  expanded: false, agentName: "claude",
};
const localSessionRow: AgentsRowView = {
  id: "session:claude:/ws:s1", type: "session", level: 2,
  label: "Refactor", source: "local",
  agentName: "claude", cwd: "/ws", sessionId: "s1",
};
const snapshotOf = (rev: number, rows: readonly AgentsRowView[], extra: Partial<AgentsSnapshot> = {}): AgentsSnapshot =>
  ({ rev, rows, focusedRowId: null, ...extra });

const actionLabels = (root: Element, rowId: string): Array<string | null> =>
  root.find((el) => el.dataset.rowId === rowId)!.querySelectorAll(".icon-btn").map((b) => b.getAttribute("aria-label"));

function harness() {
  const ctx = minimalContext();
  const listeners: Array<(snapshot: AgentsSnapshot) => void> = [];
  const sent: AgentsIntent[] = [];
  let ready = 0;
  const bridge = {
    post: (intent: AgentsIntent) => { sent.push(intent); },
    subscribe: (listener: (snapshot: AgentsSnapshot) => void) => {
      listeners.push(listener);
      return () => { const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1); };
    },
    ready: () => { ready += 1; },
  };
  return {
    ctx, listeners, sent, bridge,
    get ready() { return ready; },
    emit(snapshot: AgentsSnapshot): void { for (const listener of [...listeners]) listener(snapshot); },
  };
}

describe("agents shared component", () => {

  it("browser permittedActions ['toggle-expand'] renders no row actions and no menu", () => {
    const ctx = minimalContext();
    const mount = mountModule(ctx);
    const root = ctx.mountPoint("agents-mount");
    const h = harness();
    mount.mountAgentsView({ root, bridge: h.bridge })
      .view.update(snapshotOf(1, [agentRow, localSessionRow], { permittedActions: ["toggle-expand"] }));

    for (const id of [agentRow.id, localSessionRow.id]) {
      const row = root.find((el) => el.dataset.rowId === id)!;
      assert.equal(row.querySelector(".row-actions"), undefined, `${id} has no action container`);
      assert.equal(row.querySelector(".icon-btn"), undefined, `${id} has no action buttons`);
    }
    const agent = root.find((el) => el.dataset.rowId === agentRow.id)!;
    agent.dispatch("click");
    assert.deepEqual(JSON.parse(JSON.stringify(h.sent)), [{ command: "agents/toggle-expand", agentName: "claude" }],
      "expansion stays available through activation");
  });

  it("a non-refreshable agent row keeps its other permitted actions", () => {
    const ctx = minimalContext();
    const mount = mountModule(ctx);
    const root = ctx.mountPoint("agents-mount");
    const h = harness();
    mount.mountAgentsView({ root, bridge: h.bridge })
      .view.update(snapshotOf(1, [{ ...agentRow, refreshable: false }, localSessionRow]));

    assert.deepEqual(actionLabels(root, agentRow.id), ["Choose History Folder…", "More Actions"]);
  });

  it("permittedActions [] removes the whole action surface", () => {
    const ctx = minimalContext();
    const mount = mountModule(ctx);
    const root = ctx.mountPoint("agents-mount");
    const h = harness();
    mount.mountAgentsView({ root, bridge: h.bridge })
      .view.update(snapshotOf(1, [agentRow, localSessionRow], { permittedActions: [] }));

    assert.equal(root.querySelectorAll(".row-actions").length, 0);
    assert.equal(root.querySelectorAll(".row-menu-btn").length, 0);
  });
});
