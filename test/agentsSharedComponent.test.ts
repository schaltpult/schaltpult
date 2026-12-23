// 47-01: the shared Agents component mounts through the host adapter with no
// host globals, and the host-computed permittedActions hint gates its action
// surface. Uses the shared fake DOM (never a private stub — AGENTS.md).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentsIntent, AgentsPermittedAction, AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";
import { loadWebviewModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";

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
  it("mounts into the supplied root through the adapter and renders the snapshot", () => {
    const ctx = minimalContext();
    const mount = mountModule(ctx);
    const root = ctx.mountPoint("agents-mount");
    const h = harness();
    const mounted = mount.mountAgentsView({ root, bridge: h.bridge });

    assert.equal(h.ready, 1, "mount notifies ready exactly once");
    assert.ok(root.find((el) => el.classList.contains("agents")), "component root is inside the supplied mount point");
    mounted.view.update(snapshotOf(1, [agentRow, localSessionRow]));
    const rendered = root.find((el) => el.dataset.rowId === agentRow.id);
    assert.ok(rendered, "agent row rendered in the host root");
    assert.equal(rendered!.querySelector(".row-label")!.textContent, "Claude");
  });

  it("dispose is idempotent, unsubscribes once, and later snapshots change no DOM", () => {
    const ctx = minimalContext();
    const mount = mountModule(ctx);
    const root = ctx.mountPoint("agents-mount");
    const h = harness();
    const mounted = mount.mountAgentsView({ root, bridge: h.bridge });
    mounted.view.update(snapshotOf(1, [agentRow]));

    mounted.dispose();
    mounted.dispose();
    assert.equal(root.children.length, 0, "the adapter removes only its own view root");
    assert.equal(h.listeners.length, 0, "the bridge subscription was released");

    // A snapshot delivered after dispose must change no DOM.
    mounted.view.update(snapshotOf(2, [agentRow, localSessionRow]));
    assert.equal(root.children.length, 0);
  });

  it("omitted permittedActions keeps the full native action surface", () => {
    const ctx = minimalContext();
    const mount = mountModule(ctx);
    const root = ctx.mountPoint("agents-mount");
    const h = harness();
    mount.mountAgentsView({ root, bridge: h.bridge }).view.update(snapshotOf(1, [agentRow, localSessionRow]));

    const agent = root.find((el) => el.dataset.rowId === agentRow.id)!;
    assert.deepEqual(agent.querySelectorAll(".icon-btn").map((b) => b.getAttribute("aria-label")),
      ["Refresh Sessions", "Choose History Folder…", "More Actions"]);
    const session = root.find((el) => el.dataset.rowId === localSessionRow.id)!;
    assert.deepEqual(session.querySelectorAll(".icon-btn").map((b) => b.getAttribute("aria-label")),
      ["Copy Session ID", "Forget Session"]);
  });

  it("flipping refreshable rebuilds the agent action surface", () => {
    const ctx = minimalContext();
    const mount = mountModule(ctx);
    const root = ctx.mountPoint("agents-mount");
    const h = harness();
    const mounted = mount.mountAgentsView({ root, bridge: h.bridge });
    const full = ["Refresh Sessions", "Choose History Folder…", "More Actions"];

    mounted.view.update(snapshotOf(1, [{ ...agentRow, refreshable: true }]));
    assert.deepEqual(actionLabels(root, agentRow.id), full);

    mounted.view.update(snapshotOf(2, [{ ...agentRow, refreshable: false }]));
    assert.deepEqual(actionLabels(root, agentRow.id), ["Choose History Folder…", "More Actions"]);

    mounted.view.update(snapshotOf(3, [{ ...agentRow, refreshable: true }]));
    assert.deepEqual(actionLabels(root, agentRow.id), full);
  });

  it("gates build and patch: a later restricted snapshot strips existing actions", () => {
    const ctx = minimalContext();
    const mount = mountModule(ctx);
    const root = ctx.mountPoint("agents-mount");
    const h = harness();
    const mounted = mount.mountAgentsView({ root, bridge: h.bridge });
    mounted.view.update(snapshotOf(1, [agentRow, localSessionRow]));
    assert.equal(root.querySelectorAll(".row-actions").length, 2);

    mounted.view.update(snapshotOf(2, [agentRow, localSessionRow], { permittedActions: ["toggle-expand"] }));
    assert.equal(root.querySelectorAll(".row-actions").length, 0);
    assert.ok(root.find((el) => el.dataset.rowId === agentRow.id), "row identity survives the gated patch");
  });

  it("keeps the empty state hidden until the first snapshot, then shows its message and Add agent button", () => {
    const ctx = minimalContext();
    const mount = mountModule(ctx);
    const root = ctx.mountPoint("agents-mount");
    const h = harness();
    const mounted = mount.mountAgentsView({ root, bridge: h.bridge });
    const empty = root.find((el) => el.classList.contains("agents-empty"))!;
    assert.ok(empty, "empty state element exists");
    assert.equal(empty.hasAttribute("hidden"), true, "initially hidden before any snapshot");

    mounted.view.update(snapshotOf(1, []));
    assert.equal(empty.hasAttribute("hidden"), false, "first empty snapshot reveals it");
    assert.ok(textOf(empty).includes("No agents configured."), `message rendered: ${textOf(empty)}`);
    const add = empty.find((el) => el.tag === "button" && el.textContent === "Add agent…");
    assert.ok(add, "Add agent button rendered when add is permitted");
    assert.equal(add!.classList.contains("btn-secondary"), true);
    add!.dispatch("click");
    assert.equal(h.sent.length, 1);
    assert.equal((h.sent[0] as { command?: string }).command, "agents/add");
  });

  it("hides the empty state again with rows and omits the Add agent button when add is not permitted", () => {
    const ctx = minimalContext();
    const mount = mountModule(ctx);
    const root = ctx.mountPoint("agents-mount");
    const h = harness();
    const mounted = mount.mountAgentsView({ root, bridge: h.bridge });
    const empty = root.find((el) => el.classList.contains("agents-empty"))!;

    mounted.view.update(snapshotOf(1, []));
    assert.ok(empty.find((el) => el.tag === "button" && el.textContent === "Add agent…"), "button while permitted");
    mounted.view.update(snapshotOf(2, [], { permittedActions: ["refresh"] }));
    assert.equal(empty.find((el) => el.tag === "button" && el.textContent === "Add agent…"), undefined, "no button without add");
    mounted.view.update(snapshotOf(3, []));
    assert.ok(empty.find((el) => el.tag === "button" && el.textContent === "Add agent…"), "button returns when permitted");

    mounted.view.update(snapshotOf(4, [agentRow]));
    assert.equal(empty.hasAttribute("hidden"), true, "rows hide the empty state");
  });

  it("losing the last agent while focus is inside a row does not throw", () => {
    const ctx = minimalContext();
    const mount = mountModule(ctx);
    const root = ctx.mountPoint("agents-mount");
    const h = harness();
    const mounted = mount.mountAgentsView({ root, bridge: h.bridge });
    mounted.view.update(snapshotOf(1, [agentRow, localSessionRow]));
    const row = root.find((el) => el.dataset.rowId === localSessionRow.id)!;
    const copy = row.find((el) => el.classList.contains("icon-btn"))!;
    copy.focus();
    assert.doesNotThrow(() => mounted.view.update(snapshotOf(2, [])));
    assert.equal(root.find((el) => el.classList.contains("agents-row")), undefined, "all rows removed");
    assert.doesNotThrow(() => mounted.view.update(snapshotOf(3, [agentRow])));
  });

  it("the component module is import-pure: no host API or module-scope listener", () => {
    const source = readFileSync(resolve(__dirname, "../../src/webview/agentsComponent.ts"), "utf8");
    assert.equal(source.includes("acquireVsCodeApi"), false);
    assert.equal(source.includes("window.addEventListener"), false);
    assert.equal(source.includes("document.getElementById"), false);
  });

  it("filters agents and sessions, keeps the agent above a match, and opens it with Enter", () => {
    const h = harness();
    const root = h.ctx.mountPoint("agents-mount");
    const mounted = mountModule(h.ctx).mountAgentsView({ root, bridge: h.bridge });
    const box = root.querySelector(".agents-filter")!;
    assert.equal(box.hasAttribute("hidden"), true, "nothing to filter yet");
    const agent = (name: string, expanded: boolean): AgentsRowView => ({ ...agentRow, id: `agent:${name}`, label: name, agentName: name, expanded });
    const session = (name: string, label: string): AgentsRowView => ({ ...localSessionRow, id: `s:${name}:${label}`, label, agentName: name, sessionId: label });
    const rows = [
      agent("claude", true), session("claude", "Fix login"), session("claude", "Write docs"),
      { id: "more", type: "load-more", level: 2, label: "Load more…", agentName: "claude" } as AgentsRowView,
      agent("codex", true), session("codex", "Login page"), agent("folded", false), session("folded", "Login too"),
    ];
    h.emit(snapshotOf(1, rows));
    const input = root.querySelector(".agents-filter-input")!;
    const shown = (): string[] => root.querySelector(".agents-list")!.children.filter((el: Element) => !el.hasAttribute("hidden")).map((el: Element) => el.dataset.rowId!);
    const type = (text: string): void => { input.value = text; input.dispatch("input"); };
    assert.equal(box.hasAttribute("hidden"), false);
    assert.equal(shown().length, 7);
    type("LOGIN");
    assert.deepEqual(shown(), ["agent:claude", "s:claude:Fix login", "more", "agent:codex", "s:codex:Login page"]);
    type("codex login");
    assert.deepEqual(shown(), ["agent:claude", "more", "agent:codex", "s:codex:Login page"]);
    h.emit(snapshotOf(2, [...rows, agent("codex two", true), session("codex two", "Another login")]));
    assert.equal(shown().at(-1), "s:codex two:Another login", "new rows are filtered as well");
    const key = (name: string): Record<string, unknown> => ({ key: name, preventDefault() {}, stopPropagation() {} });
    input.dispatch("keydown", key("Enter"));
    assert.deepEqual(JSON.parse(JSON.stringify(h.sent)), [{ command: "agents/open-session", agentName: "codex", cwd: "/ws", sessionId: "Login page" }]);
    input.dispatch("keydown", key("Escape"));
    assert.equal(input.value, "");
    assert.equal(shown().length, 9);
    mounted.dispose();
  });
});
