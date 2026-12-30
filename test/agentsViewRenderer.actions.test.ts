// 13-03 full renderer suite: boots the COMPILED agents bundle via the shared
// fakeDom harness (never a private stub — AGENTS.md mandate) and pins the
// renderer-side AV-03..AV-15 truths. No fixture spawns a child process, so
// the suite holds no leaked handles and exits on its own.

import { deletionQuestions } from "../src/presentation/sessionDeletionCopy.js";
import assert from "node:assert/strict";
import { agentsRenderer, Element, textOf } from "./support/fakeDom.js";
import type { AgentsRowConfirm, AgentsRowView } from "../src/agentsView/contract.js";
import { projectAgentsSnapshot } from "../src/agentsView/projection.js";
import type { SessionTreeState } from "../src/sessionTree/model.js";
import {
  agentsSnapshotAt as snapshotOf,
  agentRow as agentRowFixture,
  hintRow as hintRowFixture,
  intentsSent,
  liveSessionRow as liveSessionRowFixture,
  loadMoreRow as loadMoreRowFixture,
  localSessionRow as localSessionRowFixture,
  rowById,
} from "./support/agentsViewFixtures.js";

const agentRow: AgentsRowView = agentRowFixture();
const liveSessionRow: AgentsRowView = liveSessionRowFixture();
const localSessionRow: AgentsRowView = localSessionRowFixture();
const hintRow: AgentsRowView = hintRowFixture();
const loadMoreRow: AgentsRowView = loadMoreRowFixture();
const collapsedAgentRow: AgentsRowView = {
  id: "agent:gemma", type: "agent", level: 1, label: "Gemma",
  expanded: false, agentName: "gemma",
};
describe("agentsViewRenderer two-step actions, menus and focus (57-03 Task 2)", () => {
  const forgetConfirm: AgentsRowConfirm = {
    kind: "forget",
    prompt: "Forget 'Fix build' from local history? The agent's own record is not deleted.",
    facts: [],
    notes: [],
    confirmLabel: "Forget session",
    cancelLabel: "Cancel forget",
  };
  const confirmRow: AgentsRowView = { ...localSessionRow, confirm: forgetConfirm };
  const introRow: AgentsRowView = {
    id: "agent:claude:auth", type: "hint", level: 2,
    label: "Authentication required", agentName: "claude",
  };
  const agentMethodRow: AgentsRowView = {
    id: "agent:claude:auth:agent-login", type: "hint", level: 2,
    label: "Browser sign-in", description: "Sign in with this method.",
    commandHint: "schaltpult.treeAuthenticate", methodId: "agent-login", agentName: "claude",
  };
  const terminalMethodRow: AgentsRowView = {
    id: "agent:claude:auth:terminal", type: "hint", level: 2,
    label: "CLI sign-in", commandHint: undefined, agentName: "claude",
  };

  const boot = (rows: readonly AgentsRowView[]) => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, rows) });
    return view;
  };
  const nonReady = (view: { sent: Record<string, unknown>[] }) =>
    view.sent.filter((m) => m.command !== "agents/ready");
  const forgetButton = (view: ReturnType<typeof agentsRenderer>, id = confirmRow.id): Element =>
    rowById(view.root, id).querySelectorAll(".icon-btn")
      .find((b) => b.getAttribute("aria-label") === "Forget session")!;

  it("Test 1: forget is two-step — open sends nothing, only the confirm emits, cancel and Escape close", () => {
    const view = boot([agentRow, confirmRow]);
    const forget = forgetButton(view);
    forget.dispatch("click");
    assert.deepEqual(nonReady(view), [], "opening the forget block sends nothing");
    let block = rowById(view.root, confirmRow.id).querySelector(".agents-inline")!;
    assert.equal(block.dataset.kind, "forget");
    assert.match(textOf(block), /Forget 'Fix build' from local history\?/);
    assert.equal(view.document.activeElement, block, "focus enters the block");

    block.querySelector(".agents-inline-action")!.dispatch("click");
    assert.deepEqual(intentsSent(view, "agents/forget-session"), [
      { command: "agents/forget-session", sessionId: "s2", agentName: "claude", cwd: "/ws" },
    ]);

    forget.dispatch("click");
    block = rowById(view.root, confirmRow.id).querySelector(".agents-inline")!;
    block.querySelector(".agents-inline-cancel")!.dispatch("click");
    assert.equal(intentsSent(view, "agents/forget-session").length, 1, "Cancel sends nothing");
    assert.equal(view.document.activeElement, forget, "Cancel returns focus to the Forget action");

    forget.dispatch("click");
    block = rowById(view.root, confirmRow.id).querySelector(".agents-inline")!;
    block.dispatch("keydown", { key: "Escape" });
    assert.equal(intentsSent(view, "agents/forget-session").length, 1, "Escape sends nothing");
    assert.equal(view.document.activeElement, forget, "Escape returns focus to the Forget action");

    // Native rows (no confirm) keep the immediate intent.
    const native = boot([agentRow, localSessionRow]);
    forgetButton(native, localSessionRow.id).dispatch("click");
    assert.equal(intentsSent(native, "agents/forget-session").length, 1);
    assert.equal(rowById(native.root, localSessionRow.id).querySelector(".agents-inline"), undefined);
  });

  it("delete asks twice, swaps the buttons, and sends only after the second answer", () => {
    const deletable: AgentsRowView = {
      ...localSessionRow, source: "live",
      deletion: deletionQuestions({ label: "Fix build", agent: "Claude", sessionId: "s2" }),
    };
    const view = boot([agentRow, deletable]);
    const row = rowById(view.root, deletable.id);
    const button = row.querySelector(".row-delete")!;
    const block = () => row.querySelector(".agents-inline")!;
    const order = () => block().querySelector(".agents-inline-actions")!.children.map(child => child.textContent);
    button.dispatch("click");
    assert.match(textOf(block()), /Delete 'Fix build' at Claude\?/);
    assert.deepEqual(order(), ["Continue…", "Keep session"]);
    block().querySelector(".agents-inline-action")!.dispatch("click");
    assert.deepEqual(nonReady(view), [], "the first answer sends nothing");
    assert.match(textOf(block()), /cannot be undone/);
    assert.deepEqual(order(), ["Keep session", "Delete for good"]);

    block().querySelector(".agents-inline-cancel")!.dispatch("click");
    assert.equal(block().hasAttribute("hidden"), true);
    button.dispatch("click");
    assert.match(textOf(block()), /Delete 'Fix build' at Claude\?/, "it starts over");
    assert.deepEqual(order(), ["Continue…", "Keep session"]);
    block().querySelector(".agents-inline-action")!.dispatch("click");
    block().querySelector(".agents-inline-action")!.dispatch("click");
    assert.deepEqual(nonReady(view), [{ command: "agents/delete-session", agentName: "claude", cwd: "/ws", sessionId: "s2" }]);

    // A chat opened the session while the question was on the screen.
    button.dispatch("click");
    const { deletion: _deletion, ...open } = deletable;
    view.receive({ t: "agents", snapshot: snapshotOf(2, [agentRow, open]) });
    assert.equal(row.querySelector(".agents-inline") ?? undefined, undefined);
  });

  it("Test 2: copy echoes the row identity; a host status appears once and clears with the next snapshot", () => {
    const view = boot([agentRow, { ...localSessionRow, status: { tone: "info", text: "Copied" } }]);
    rowById(view.root, localSessionRow.id).querySelectorAll(".icon-btn")[0]!.dispatch("click");
    assert.deepEqual(intentsSent(view, "agents/copy-session-id"), [
      { command: "agents/copy-session-id", sessionId: "s2", agentName: "claude", cwd: "/ws" },
    ]);
    const row = rowById(view.root, localSessionRow.id);
    const status = row.querySelector(".row-status")!;
    assert.equal(status.getAttribute("role"), "status");
    assert.equal(status.dataset.tone, "info");
    assert.equal(status.textContent, "Copied");

    view.receive({ t: "agents", snapshot: snapshotOf(2, [agentRow, localSessionRow]) });
    assert.equal(rowById(view.root, localSessionRow.id).querySelector(".row-status"), undefined,
      "a later projection without a status clears it");
  });

  it("Test 3: the session-row menu exposes Copy and Forget, moves with arrows and closes on Escape", () => {
    const view = boot([agentRow, confirmRow]);
    rowById(view.root, confirmRow.id).dispatch("keydown", { key: "ContextMenu" });
    let menu = view.root.querySelector(".row-menu-popup")!;
    assert.deepEqual(menu.querySelectorAll(".row-menu-item").map((b) => b.textContent),
      ["Copy session ID", "Forget session"]);

    menu.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(view.document.activeElement, menu.querySelectorAll(".row-menu-item")[1]);
    menu.dispatch("keydown", { key: "Enter" });
    assert.equal(view.root.querySelector(".row-menu-popup"), undefined, "menu closed after activation");
    assert.equal(rowById(view.root, confirmRow.id).querySelector(".agents-inline")!.dataset.kind, "forget",
      "the Forget menu item opens the local block");

    rowById(view.root, confirmRow.id).dispatch("keydown", { key: "F10", shiftKey: true });
    menu = view.root.querySelector(".row-menu-popup")!;
    menu.dispatch("keydown", { key: "Escape" });
    assert.equal(view.root.querySelector(".row-menu-popup"), undefined);
    assert.equal(view.document.activeElement, rowById(view.root, confirmRow.id), "focus restored to the row");

    // Agent rows keep the Edit/Remove menu.
    rowById(view.root, "agent:claude").dispatch("keydown", { key: "F10", shiftKey: true });
    assert.deepEqual(view.root.querySelector(".row-menu-popup")!.querySelectorAll(".row-menu-item").map((b) => b.textContent),
      ["Edit agent", "Remove agent"]);
  });

  it("Test 4: only an agent-type method row emits authenticate; intro and terminal rows are inert", () => {
    const view = boot([agentRow, introRow, agentMethodRow, terminalMethodRow]);
    rowById(view.root, agentMethodRow.id).dispatch("click");
    rowById(view.root, agentMethodRow.id).dispatch("keydown", { key: "Enter" });
    assert.deepEqual(intentsSent(view, "agents/authenticate"), [
      { command: "agents/authenticate", agentName: "claude", methodId: "agent-login" },
      { command: "agents/authenticate", agentName: "claude", methodId: "agent-login" },
    ]);
    for (const id of [introRow.id, terminalMethodRow.id]) {
      rowById(view.root, id).dispatch("click");
      rowById(view.root, id).dispatch("keydown", { key: "Enter" });
      rowById(view.root, id).dispatch("keydown", { key: " " });
    }
    assert.equal(intentsSent(view, "agents/authenticate").length, 2, "inert auth rows send nothing");
    assert.equal(view.root.querySelectorAll(".icon-btn").find((b) => b.getAttribute("aria-label") === "Authenticate"), undefined,
      "no bare Authenticate control exists");
  });

  it("Test 5: load-more emits only while rendered; inert leaves and inert rows stay keyboard reachable", () => {
    const view = boot([agentRow, loadMoreRow]);
    rowById(view.root, loadMoreRow.id).dispatch("keydown", { key: " " });
    assert.deepEqual(intentsSent(view, "agents/load-more"), [{ command: "agents/load-more", agentName: "claude" }]);

    const leaves: AgentsRowView[] = [
      { id: "agent:claude:loading", type: "hint", level: 2, label: "Loading…", hintGlyph: "spinner", agentName: "claude" },
      { id: "agent:claude:cold", type: "hint", level: 2, label: "No history yet", agentName: "claude" },
      { id: "agent:claude:unavailable", type: "hint", level: 2, label: "History unavailable", agentName: "claude" },
      { id: "agent:claude:live-empty", type: "hint", level: 2, label: "No sessions for this folder", agentName: "claude" },
    ];
    const inertView = boot([agentRow, ...leaves]);
    for (const leaf of leaves) {
      rowById(inertView.root, leaf.id).dispatch("click");
      rowById(inertView.root, leaf.id).dispatch("keydown", { key: "Enter" });
      rowById(inertView.root, leaf.id).dispatch("keydown", { key: " " });
    }
    assert.deepEqual(nonReady(inertView), [], "inert leaves never send an intent");

    const nav = boot([agentRow, { ...liveSessionRow, openable: false }, localSessionRow]);
    rowById(nav.root, "agent:claude").dispatch("keydown", { key: "ArrowDown" });
    assert.equal(nav.document.activeElement?.dataset.rowId, liveSessionRow.id, "arrow reaches the inert row");
    rowById(nav.root, liveSessionRow.id).dispatch("keydown", { key: "ArrowDown" });
    assert.equal(nav.document.activeElement?.dataset.rowId, localSessionRow.id);
    rowById(nav.root, localSessionRow.id).dispatch("keydown", { key: "Home" });
    assert.equal(nav.document.activeElement?.dataset.rowId, "agent:claude");
  });

  it("Test 6: an open block and focus survive snapshots; a removed owner falls back to its agent row", () => {
    const view = boot([agentRow, confirmRow]);
    forgetButton(view).dispatch("click");
    const block = rowById(view.root, confirmRow.id).querySelector(".agents-inline")!;
    view.receive({ t: "agents", snapshot: snapshotOf(2, [agentRow, { ...confirmRow, label: "Fix build (renamed)" }]) });
    const after = rowById(view.root, confirmRow.id).querySelector(".agents-inline")!;
    assert.equal(after, block, "the block element survives the patch");
    assert.ok(!after.hasAttribute("hidden"), "the block stays open");
    assert.equal(view.document.activeElement, block, "focus stays inside the block");

    // A removed focus owner falls back to its parent agent row.
    const focusView = boot([agentRow, liveSessionRow, localSessionRow]);
    rowById(focusView.root, "agent:claude").dispatch("keydown", { key: "ArrowDown" });
    assert.equal(focusView.document.activeElement?.dataset.rowId, liveSessionRow.id);
    focusView.receive({ t: "agents", snapshot: snapshotOf(2, [agentRow, localSessionRow]) });
    assert.equal(focusView.document.activeElement?.dataset.rowId, "agent:claude", "removed owner falls back to the agent");

    // A spinner leaf added by a refresh never steals focus.
    const spinner = boot([agentRow, liveSessionRow]);
    spinner.receive({ t: "agents", snapshot: snapshotOf(2, [
      { ...agentRow, spinner: true },
      { id: "agent:claude:loading", type: "hint", level: 2, label: "Loading…", hintGlyph: "spinner", agentName: "claude" },
    ]) });
    assert.equal(spinner.document.activeElement, null, "loading never pushes focus into the branch");
    const owner = spinner.root.querySelectorAll(".agents-row").find((r) => r.getAttribute("tabindex") === "0");
    assert.equal(owner?.dataset.rowId, "agent:claude");
  });
});
