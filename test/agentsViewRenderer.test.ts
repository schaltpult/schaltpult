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
describe("agentsViewRenderer (compiled bundle via shared fakeDom)", () => {
  it("boots posting agents/ready, renders every row verbatim with always-visible tier-1 buttons", () => {
    const view = agentsRenderer();
    assert.deepEqual(view.sent, [{ command: "agents/ready" }]);
    view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, liveSessionRow, hintRow, loadMoreRow]) });

    const agent = rowById(view.root, "agent:claude");
    assert.equal(agent.querySelector(".row-label")!.textContent, "Claude");
    // AV-03: all three tier-1 actions are in the DOM unconditionally — no
    // hover/focus precondition exists anywhere in this renderer.
    const labels = agent.querySelectorAll(".icon-btn").map((b) => b.getAttribute("aria-label"));
    assert.deepEqual(labels, ["Refresh Sessions", "Choose History Folder…", "More Actions"]);

    // Tier-2 labels/suffixes verbatim (D13-16).
    assert.equal(rowById(view.root, liveSessionRow.id).querySelector(".row-label")!.textContent, "Refactor (open in Chat)");
    assert.equal(rowById(view.root, hintRow.id).querySelector(".row-label")!.textContent, "Grant access…");
    assert.equal(rowById(view.root, loadMoreRow.id).querySelector(".row-label")!.textContent, "Load more…");
    // Tier-2 hint/load-more rows carry no action buttons.
    for (const id of [hintRow.id, loadMoreRow.id]) {
      assert.equal(rowById(view.root, id).querySelector(".icon-btn"), undefined, `${id} has no actions`);
    }
  });

  it("AV-03: tier-1 button clicks post their intents with stopPropagation", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow]) });
    const [refresh, folder] = rowById(view.root, "agent:claude").querySelectorAll(".icon-btn");

    refresh.dispatch("click");
    assert.deepEqual(intentsSent(view, "agents/refresh"), [{ command: "agents/refresh", agentName: "claude" }]);
    assert.equal(refresh.stoppedPropagation, true, "click never leaks to row activation");

    folder.dispatch("click");
    assert.deepEqual(intentsSent(view, "agents/choose-folder"), [{ command: "agents/choose-folder" }]);
    assert.equal(intentsSent(view, "agents/toggle-expand").length, 0, "no row activation fired");
  });

  describe("AV-05: row menu", () => {
    const boot = () => {
      const view = agentsRenderer();
      view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, collapsedAgentRow]) });
      return view;
    };

    it("ellipsis click opens the Edit/Remove menu; item click posts the intent", () => {
      const view = boot();
      const menuBtn = rowById(view.root, "agent:claude").querySelector(".row-menu-btn")!;
      menuBtn.dispatch("click");
      const menu = view.root.querySelector(".row-menu-popup");
      assert.ok(menu, "menu open");
      assert.equal(menu!.dataset.menuFor, "agent:claude");
      const items = menu!.querySelectorAll(".row-menu-item").map((b) => b.textContent);
      assert.deepEqual(items, ["Edit agent", "Remove agent"]);
      menu!.querySelectorAll(".row-menu-item")[0]!.dispatch("click");
      assert.deepEqual(intentsSent(view, "agents/edit"), [{ command: "agents/edit", agentName: "claude" }]);
      assert.equal(view.root.querySelector(".row-menu-popup"), undefined, "menu closed after selection");
    });

    it("contextmenu on the agent row opens the same menu (D13-08)", () => {
      const view = boot();
      rowById(view.root, "agent:gemma").dispatch("contextmenu");
      const menu = view.root.querySelector(".row-menu-popup");
      assert.ok(menu);
      assert.equal(menu!.dataset.menuFor, "agent:gemma");
      menu!.querySelectorAll(".row-menu-item")[1]!.dispatch("click");
      assert.deepEqual(intentsSent(view, "agents/remove"), [{ command: "agents/remove", agentName: "gemma" }]);
    });

    it("Escape closes the menu and restores focus to the opener", () => {
      const view = boot();
      const menuBtn = rowById(view.root, "agent:claude").querySelector(".row-menu-btn")!;
      menuBtn.dispatch("click");
      const menu = view.root.querySelector(".row-menu-popup")!;
      assert.equal(view.document.activeElement, menu.querySelector(".row-menu-item"), "first item focused");
      menu.dispatch("keydown", { key: "Escape" });
      assert.equal(view.root.querySelector(".row-menu-popup"), undefined, "menu closed");
      assert.equal(view.document.activeElement, menuBtn, "focus returned to the opener");
    });

    it("only one popup is open at a time", () => {
      const view = boot();
      rowById(view.root, "agent:claude").querySelector(".row-menu-btn")!.dispatch("click");
      rowById(view.root, "agent:gemma").querySelector(".row-menu-btn")!.dispatch("click");
      const menus = view.root.querySelectorAll(".row-menu-popup");
      assert.equal(menus.length, 1);
      assert.equal(menus[0].dataset.menuFor, "agent:gemma");
    });

    it("an outside click closes the open menu", () => {
      const view = boot();
      rowById(view.root, "agent:claude").querySelector(".row-menu-btn")!.dispatch("click");
      // Clicks bubble to the tree container in the real DOM; the harness
      // dispatches at the container directly (no synthetic bubbling).
      view.root.querySelector(".agents-list")!.dispatch("click", { target: undefined });
      assert.equal(view.root.querySelector(".row-menu-popup"), undefined, "menu closed");
    });
  });

  describe("AV-06: session-row Copy/Forget reveal", () => {
    it("buttons live in the DOM; the focused row carries the .focused reveal class", () => {
      const view = agentsRenderer();
      view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, localSessionRow, liveSessionRow]) });
      const local = rowById(view.root, localSessionRow.id);
      const live = rowById(view.root, liveSessionRow.id);
      const localLabels = local.querySelectorAll(".icon-btn").map((b) => b.getAttribute("aria-label"));
      assert.deepEqual(localLabels, ["Copy Session ID", "Forget Session"]);
      // Forget absent on source:'live' rows (D-08).
      assert.deepEqual(
        live.querySelectorAll(".icon-btn").map((b) => b.getAttribute("aria-label")),
        ["Copy Session ID"],
      );
      // Reveal is CSS (display) keyed on :hover and the .focused class —
      // the renderer must stamp .focused on the roving-focus owner.
      const owner = view.root.querySelectorAll(".agents-row").find((r) => r.classList.contains("focused"));
      assert.ok(owner, "a focused row exists for the keyboard reveal path");
    });
  });

  it("AV-09: load-more row renders iff present; label swaps with the snapshot", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, loadMoreRow]) });
    assert.equal(rowById(view.root, loadMoreRow.id).querySelector(".row-label")!.textContent, "Load more…");
    rowById(view.root, loadMoreRow.id).dispatch("click");
    assert.deepEqual(intentsSent(view, "agents/load-more"), [{ command: "agents/load-more", agentName: "claude" }]);
    // Fetching: the label is snapshot data (AV-21) — "Loading more…".
    view.receive({ t: "agents", snapshot: snapshotOf(2, [agentRow, { ...loadMoreRow, label: "Loading more…" }]) });
    assert.equal(rowById(view.root, loadMoreRow.id).querySelector(".row-label")!.textContent, "Loading more…");
    // Exhaustion: cursor null → row absent.
    view.receive({ t: "agents", snapshot: snapshotOf(3, [agentRow]) });
    assert.equal(view.root.find((el) => el.dataset.rowId === loadMoreRow.id), undefined);
  });

  it("AV-10: spinner swaps the agent icon while children stay rendered", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, liveSessionRow]) });
    const agent = rowById(view.root, "agent:claude");
    view.receive({ t: "agents", snapshot: snapshotOf(2, [{ ...agentRow, spinner: true }, liveSessionRow]) });
    const spinner = agent.querySelectorAll(".row-icon").find((i) => i.classList.contains("spinner"))!;
    assert.ok(spinner, "spinner glyph present");
    assert.ok(!spinner.hasAttribute("hidden"), "spinner shown");
    assert.ok(agent.querySelectorAll(".row-icon")[0]!.hasAttribute("hidden"), "robot glyph hidden");
    // Children remain rendered and interactive underneath.
    const session = rowById(view.root, liveSessionRow.id);
    assert.ok(!session.hasAttribute("hidden"), "session row still visible");
    session.querySelectorAll(".icon-btn")[0]!.dispatch("click");
    assert.deepEqual(intentsSent(view, "agents/copy-session-id"), [
      { command: "agents/copy-session-id", sessionId: "s1", agentName: "claude", cwd: "/ws" },
    ]);
  });

  it("AV-11: aria tree semantics — roles, levels, expanded flags", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, liveSessionRow, collapsedAgentRow]) });
    const tree = view.root.querySelector(".agents-list")!;
    assert.equal(tree.getAttribute("role"), "tree");
    assert.equal(tree.getAttribute("aria-label"), "Agents");
    const claude = rowById(view.root, "agent:claude");
    assert.equal(claude.getAttribute("role"), "treeitem");
    assert.equal(claude.getAttribute("aria-level"), "1");
    assert.equal(claude.getAttribute("aria-expanded"), "true");
    assert.equal(rowById(view.root, "agent:gemma").getAttribute("aria-expanded"), "false");
    const session = rowById(view.root, liveSessionRow.id);
    assert.equal(session.getAttribute("role"), "treeitem");
    assert.equal(session.getAttribute("aria-level"), "2");
    assert.equal(session.hasAttribute("aria-expanded"), false, "leaves carry no aria-expanded");
  });

  it("collapsed agents hide their tier-2 children (13-02 renderer contract)", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [{ ...agentRow, expanded: false }, liveSessionRow]) });
    assert.ok(rowById(view.root, liveSessionRow.id).hasAttribute("hidden"), "child hidden while collapsed");
    view.receive({ t: "agents", snapshot: snapshotOf(2, [{ ...agentRow, expanded: true }, liveSessionRow]) });
    assert.ok(!rowById(view.root, liveSessionRow.id).hasAttribute("hidden"), "child shown when expanded");
  });

  describe("AV-12: key map (D13-11)", () => {
    const boot = () => {
      const view = agentsRenderer();
      view.receive({
        t: "agents",
        snapshot: snapshotOf(1, [agentRow, liveSessionRow, localSessionRow, collapsedAgentRow]),
      });
      return view;
    };
    const focusedRowId = (view: ReturnType<typeof agentsRenderer>): string | undefined =>
      view.document.activeElement?.dataset.rowId;

    it("ArrowDown/ArrowUp move focus between visible rows", () => {
      const view = boot();
      rowById(view.root, "agent:claude").dispatch("keydown", { key: "ArrowDown" });
      assert.equal(focusedRowId(view), liveSessionRow.id);
      rowById(view.root, liveSessionRow.id).dispatch("keydown", { key: "ArrowDown" });
      assert.equal(focusedRowId(view), localSessionRow.id);
      rowById(view.root, localSessionRow.id).dispatch("keydown", { key: "ArrowUp" });
      assert.equal(focusedRowId(view), liveSessionRow.id);
    });

    it("ArrowRight expands a collapsed agent (posts toggle-expand) or moves to the first child", () => {
      const view = boot();
      rowById(view.root, "agent:gemma").dispatch("keydown", { key: "ArrowRight" });
      assert.deepEqual(intentsSent(view, "agents/toggle-expand"), [{ command: "agents/toggle-expand", agentName: "gemma" }]);
      rowById(view.root, "agent:claude").dispatch("keydown", { key: "ArrowRight" });
      assert.equal(focusedRowId(view), liveSessionRow.id, "expanded agent moves to first child");
    });

    it("ArrowLeft collapses an expanded agent, or moves a tier-2 row to its parent", () => {
      const view = boot();
      rowById(view.root, localSessionRow.id).dispatch("keydown", { key: "ArrowLeft" });
      assert.equal(focusedRowId(view), "agent:claude");
      rowById(view.root, "agent:claude").dispatch("keydown", { key: "ArrowLeft" });
      assert.deepEqual(intentsSent(view, "agents/toggle-expand"), [{ command: "agents/toggle-expand", agentName: "claude" }]);
    });

    it("Enter/Space activate: agent toggles, session opens, hint posts its command", () => {
      const view = agentsRenderer();
      view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, liveSessionRow, hintRow]) });
      rowById(view.root, "agent:claude").dispatch("keydown", { key: "Enter" });
      assert.deepEqual(intentsSent(view, "agents/toggle-expand"), [{ command: "agents/toggle-expand", agentName: "claude" }]);
      rowById(view.root, liveSessionRow.id).dispatch("keydown", { key: " " });
      assert.deepEqual(intentsSent(view, "agents/open-session"), [
        { command: "agents/open-session", agentName: "claude", cwd: "/ws", sessionId: "s1" },
      ]);
      rowById(view.root, hintRow.id).dispatch("keydown", { key: "Enter" });
      assert.deepEqual(intentsSent(view, "agents/consent"), [{ command: "agents/consent", agentName: "claude" }]);
    });

    it("Home/End jump to the first/last visible row", () => {
      const view = boot();
      rowById(view.root, localSessionRow.id).dispatch("keydown", { key: "Home" });
      assert.equal(focusedRowId(view), "agent:claude");
      rowById(view.root, "agent:claude").dispatch("keydown", { key: "End" });
      assert.equal(focusedRowId(view), "agent:gemma");
    });

    it("no type-ahead: a plain character key neither moves focus nor posts intents", () => {
      const view = boot();
      rowById(view.root, "agent:claude").dispatch("keydown", { key: "c" });
      assert.equal(focusedRowId(view), undefined, "focus untouched");
      assert.equal(view.sent.filter((m) => m.command !== "agents/ready").length, 0);
    });
  });

  it("AV-13: exactly one tabindex=0 row across interactions and replays", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, liveSessionRow, collapsedAgentRow]) });
    const countZero = () =>
      view.root.querySelectorAll(".agents-row").filter((r) => r.getAttribute("tabindex") === "0").length;
    assert.equal(countZero(), 1);
    rowById(view.root, "agent:claude").dispatch("keydown", { key: "ArrowDown" });
    assert.equal(countZero(), 1);
    view.receive({ t: "agents", snapshot: snapshotOf(2, [agentRow, liveSessionRow, collapsedAgentRow]) });
    assert.equal(countZero(), 1, "replay keeps exactly one tab stop");
    // Buttons are never separate tab stops.
    for (const btn of view.root.querySelectorAll(".icon-btn")) {
      assert.equal(btn.getAttribute("tabindex"), "-1");
    }
  });

  it("AV-14: focusedRowId is restored after a fresh-snapshot replay", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, liveSessionRow]) });
    view.receive({ t: "agents", snapshot: snapshotOf(2, [agentRow, liveSessionRow], liveSessionRow.id) });
    const owner = view.root.querySelectorAll(".agents-row").find((r) => r.getAttribute("tabindex") === "0")!;
    assert.equal(owner.dataset.rowId, liveSessionRow.id);
    assert.ok(owner.classList.contains("focused"));
  });

  it("AV-15: stale and duplicate revisions leave the DOM untouched", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(5, [agentRow]) });
    const stale = snapshotOf(5, [{ ...agentRow, label: "Stale" }]);
    view.receive({ t: "agents", snapshot: stale });
    assert.equal(rowById(view.root, "agent:claude").querySelector(".row-label")!.textContent, "Claude");
    view.receive({ t: "agents", snapshot: snapshotOf(4, [{ ...agentRow, label: "Older" }]) });
    assert.equal(rowById(view.root, "agent:claude").querySelector(".row-label")!.textContent, "Claude");
  });

  it("keyed patch: a changed label patches textContent without recreating the row element", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, liveSessionRow]) });
    const rowEl = rowById(view.root, "agent:claude");
    const labelEl = rowEl.querySelector(".row-label")!;
    view.receive({ t: "agents", snapshot: snapshotOf(2, [{ ...agentRow, label: "Claude Code" }, liveSessionRow]) });
    const rowAfter = rowById(view.root, "agent:claude");
    assert.equal(rowAfter, rowEl, "row element identity survives the snapshot");
    assert.equal(rowAfter.querySelector(".row-label"), labelEl, "label element patched in place");
    assert.equal(labelEl.textContent, "Claude Code");
  });
});
