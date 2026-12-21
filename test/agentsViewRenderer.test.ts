// 13-03 full renderer suite: boots the COMPILED agents bundle via the shared
// fakeDom harness (never a private stub — AGENTS.md mandate) and pins the
// renderer-side AV-03..AV-15 truths. No fixture spawns a child process, so
// the suite holds no leaked handles and exits on its own.

import assert from "node:assert/strict";
import { AGENTS_RULES, AGENTS_STYLES } from "../src/webview/agentsStyles.js";
import { agentsRenderer, Element, textOf } from "./support/fakeDom.js";
import type { AgentsRowConfirm, AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";
import { projectAgentsSnapshot } from "../src/agentsView/projection.js";
import type { SessionTreeState } from "../src/sessionTree/model.js";

const agentRow: AgentsRowView = {
  id: "agent:claude", type: "agent", level: 1, label: "Claude",
  description: "acpgui", tooltip: "Claude\nHistory folder: /ws",
  expanded: true, agentName: "claude",
};
const collapsedAgentRow: AgentsRowView = {
  id: "agent:gemma", type: "agent", level: 1, label: "Gemma",
  expanded: false, agentName: "gemma",
};
const liveSessionRow: AgentsRowView = {
  id: "session:claude:/ws:s1", type: "session", level: 2,
  label: "Refactor (open in Chat)", description: "5m ago — Cannot reopen", source: "live",
  agentName: "claude", cwd: "/ws", sessionId: "s1",
};
const localSessionRow: AgentsRowView = {
  id: "session:claude:/ws:s2", type: "session", level: 2,
  label: "Fix build", description: "1h ago — Earlier messages unavailable", source: "local",
  agentName: "claude", cwd: "/ws", sessionId: "s2",
};
const hintRow: AgentsRowView = {
  id: "agent:claude:consent", type: "hint", level: 2,
  label: "Grant access…", commandHint: "schaltpult.grantAgentAccess", agentName: "claude",
};
const loadMoreRow: AgentsRowView = {
  id: "agent:claude:load-more", type: "load-more", level: 2,
  label: "Load more…", commandHint: "schaltpult.loadMoreSessions", agentName: "claude",
};

const snapshotOf = (rev: number, rows: readonly AgentsRowView[], focusedRowId: string | null = null): AgentsSnapshot =>
  ({ rev, rows, focusedRowId });

function rowById(root: Element, id: string): Element {
  const row = root.find((el) => el.dataset.rowId === id);
  assert.ok(row, `row ${id} rendered`);
  return row;
}

function intentsSent(view: { sent: Record<string, unknown>[] }, command: string): Record<string, unknown>[] {
  return view.sent.filter((m) => m.command === command);
}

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

  it("AV-04: every .icon-btn contains exactly one svg and no text content", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, localSessionRow]) });
    const buttons = view.root.querySelectorAll(".icon-btn");
    assert.equal(buttons.length, 5, "3 tier-1 + copy + forget");
    for (const btn of buttons) {
      // The fake DOM stores innerHTML as markup text (no parser), so the
      // "exactly one svg child, no text" assertion reads the markup string.
      assert.equal(btn.innerHTML.split("<svg").length - 1, 1, "exactly one svg element");
      assert.ok(!/<\/svg>[\s\S]*?</.test(btn.innerHTML.replace("</svg>", "")), "nothing after the svg");
      assert.equal(btn.textContent, "", "no text glyph buttons");
    }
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

    it("Copy/Forget clicks post their intents without activating the row", () => {
      const view = agentsRenderer();
      view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, localSessionRow]) });
      const [copy, forget] = rowById(view.root, localSessionRow.id).querySelectorAll(".icon-btn");
      copy.dispatch("click");
      assert.deepEqual(intentsSent(view, "agents/copy-session-id"), [
        { command: "agents/copy-session-id", sessionId: "s2", agentName: "claude", cwd: "/ws" },
      ]);
      forget.dispatch("click");
      assert.deepEqual(intentsSent(view, "agents/forget-session"), [
        { command: "agents/forget-session", sessionId: "s2", agentName: "claude", cwd: "/ws" },
      ]);
      assert.equal(intentsSent(view, "agents/open-session").length, 0, "no row activation leaked");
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

    it("hidden (collapsed-branch) rows are skipped by navigation", () => {
      const view = agentsRenderer();
      view.receive({
        t: "agents",
        snapshot: snapshotOf(1, [agentRow, liveSessionRow, { ...collapsedAgentRow, expanded: false }]),
      });
      rowById(view.root, liveSessionRow.id).dispatch("keydown", { key: "ArrowDown" });
      // No hidden child of gemma intervenes; the next visible row is gemma.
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

  it("removes rows that disappear from the snapshot", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [agentRow, liveSessionRow]) });
    view.receive({ t: "agents", snapshot: snapshotOf(2, [agentRow]) });
    assert.equal(view.root.find((el) => el.dataset.rowId === liveSessionRow.id), undefined);
  });
});

// 57-03 Task 1: the browser projection's inert row, polite status and inline
// consent block, driven through the real projection and the shared harness.
describe("agentsViewRenderer browser states (57-03)", () => {
  const CWD = "/ws/project";
  const localRowId = `session:demo-agent:${CWD}:local-1`;
  const consentRowId = "agent:demo-agent:consent";
  const consentConfirm: AgentsRowConfirm = {
    kind: "consent",
    prompt: "Allow this agent to list its saved sessions?",
    facts: [
      { label: "Runs", value: "demo-agent --serve", mono: true },
      { label: "Working directory", value: CWD, mono: true },
    ],
    notes: ["Only this agent definition is trusted for this folder."],
    confirmLabel: "Grant discovery access",
    cancelLabel: "Cancel grant",
    revision: "rev-1",
  };

  function browserRows(): readonly AgentsRowView[] {
    const state: SessionTreeState = {
      agents: [{ name: "demo-agent", displayName: "Demo Agent", executable: "demo-agent" }],
      historyCwd: CWD,
      // sessionList known, no reopen capability: the saved row is inert.
      capabilities: { "demo-agent": { sessionList: true, loadSession: false, sessionResume: false } as never },
      entries: [{
        agentName: "demo-agent", cwd: CWD, sessionId: "local-1",
        title: undefined, firstPrompt: undefined, createdAt: 1, lastActiveAt: 1,
      }],
      openSessions: [],
      consented: {},
      listings: {},
      refreshing: {},
      now: 1,
      browser: true,
    };
    return projectAgentsSnapshot({
      state,
      expandedAgents: new Set(["demo-agent"]),
      focusedRowId: null,
      annotations: {
        [consentRowId]: { confirm: consentConfirm },
        [localRowId]: { status: { tone: "error", text: "Copy failed." } },
      },
    }).rows;
  }

  it("an inert row, a polite status and an inline consent block render from the browser projection", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, browserRows()) });
    const inert = rowById(view.root, localRowId);
    assert.equal(inert.getAttribute("aria-disabled"), "true");
    assert.equal(intentsSent(view, "agents/open-session").length, 0);

    inert.dispatch("click");
    inert.dispatch("keydown", { key: "Enter" });
    inert.dispatch("keydown", { key: " " });
    assert.deepEqual(intentsSent(view, "agents/open-session"), [], "an inert row never activates");

    const status = inert.querySelector(".row-status")!;
    assert.equal(status.getAttribute("role"), "status");
    assert.equal(status.dataset.tone, "error");
    assert.equal(status.textContent, "Copy failed.");

    const consent = rowById(view.root, consentRowId);
    const before = view.sent.length;
    consent.dispatch("click");
    assert.equal(view.sent.length, before, "opening the consent block sends nothing");
    let block = consent.querySelector(".agents-inline")!;
    assert.equal(block.dataset.kind, "consent");
    assert.match(textOf(block), /Allow this agent to list its saved sessions\?/);
    assert.match(textOf(block), /demo-agent --serve/);
    assert.match(textOf(block), new RegExp(CWD.replace(/\//g, "\\/")));
    assert.match(textOf(block), /Only this agent definition is trusted for this folder\./);
    assert.equal(block.querySelector(".agents-inline-action")!.textContent, "Grant discovery access");
    assert.equal(block.querySelector(".agents-inline-cancel")!.textContent, "Cancel grant");
    assert.equal(view.document.activeElement, block, "focus enters the block");

    block.dispatch("keydown", { key: "Escape" });
    assert.ok(consent.querySelector(".agents-inline")!.hasAttribute("hidden"), "Escape closes the block");
    assert.equal(view.document.activeElement, consent, "focus returns to the consent row");

    consent.dispatch("click");
    block = consent.querySelector(".agents-inline")!;
    block.querySelector(".agents-inline-action")!.dispatch("click");
    assert.deepEqual(intentsSent(view, "agents/consent"), [
      { command: "agents/consent", agentName: "demo-agent", revision: "rev-1" },
    ]);
    assert.equal(intentsSent(view, "agents/consent").length, 1, "exactly one consent intent per confirm activation");
  });
});

// 57 review WR-03/WR-04: the consent a user grants is the agent definition they read, and
// DOM ids stay valid for aria-labelledby whatever the row identity contains.
describe("agentsViewRenderer consent revision and label ids (57 WR-03/WR-04)", () => {
  const consentRow: AgentsRowView = {
    id: "agent:demo-agent:consent", type: "hint", level: 2,
    label: "Grant access…", commandHint: "schaltpult.grantAgentAccess", agentName: "demo-agent",
  };
  const confirmFor = (revision: string, runs: string): AgentsRowConfirm => ({
    kind: "consent",
    prompt: "Allow this agent to list its saved sessions?",
    facts: [{ label: "Runs", value: runs, mono: true }],
    notes: [],
    confirmLabel: "Grant discovery access",
    cancelLabel: "Cancel grant",
    revision,
  });
  const demoAgentRow: AgentsRowView = {
    id: "agent:demo-agent", type: "agent", level: 1, label: "Demo Agent", expanded: true, agentName: "demo-agent",
  };
  const withConfirm = (confirm: AgentsRowConfirm): AgentsRowView => ({ ...consentRow, confirm });

  it("WR-03: an agent definition change under an open consent block closes it, and only a fresh open grants the new revision", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [demoAgentRow, withConfirm(confirmFor("rev-1", "demo-agent --serve"))]) });
    const consent = rowById(view.root, consentRow.id);
    consent.dispatch("click");
    let block = consent.querySelector(".agents-inline")!;
    assert.ok(!block.hasAttribute("hidden"), "the user opened the block and is reading rev-1");

    // The effective agent definition changes under the open block.
    view.receive({ t: "agents", snapshot: snapshotOf(2, [demoAgentRow, withConfirm(confirmFor("rev-2", "demo-agent --other-flag"))]) });
    block = rowById(view.root, consentRow.id).querySelector(".agents-inline")!;
    assert.ok(block.hasAttribute("hidden"), "a changed agentDefinition forces a re-review: the block is closed");
    assert.deepEqual(intentsSent(view, "agents/consent"), [], "nothing was granted for a command the user never read");

    // The user re-opens, reads the new command and grants it.
    rowById(view.root, consentRow.id).dispatch("click");
    block = rowById(view.root, consentRow.id).querySelector(".agents-inline")!;
    assert.match(textOf(block), /--other-flag/);
    block.querySelector(".agents-inline-action")!.dispatch("click");
    assert.deepEqual(intentsSent(view, "agents/consent"), [
      { command: "agents/consent", agentName: "demo-agent", revision: "rev-2" },
    ]);
  });

  it("iteration-2 WR-02: a pushed agent definition change closes the block without stealing focus that was elsewhere", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [demoAgentRow, withConfirm(confirmFor("rev-1", "demo-agent --serve"))]) });
    rowById(view.root, consentRow.id).dispatch("click");
    // The user moved on to another control (the chat composer, say) while the
    // block was open.
    const composer = new Element("textarea");
    view.document.activeElement = composer;
    view.receive({ t: "agents", snapshot: snapshotOf(2, [demoAgentRow, withConfirm(confirmFor("rev-2", "demo-agent --other-flag"))]) });
    const block = rowById(view.root, consentRow.id).querySelector(".agents-inline")!;
    assert.ok(block.hasAttribute("hidden"), "the superseded block still closes");
    assert.equal(view.document.activeElement, composer, "a background snapshot does not pull focus into the Agents row");
  });

  it("iteration-2 WR-02: a pushed agent definition change keeps focus on the row when it was inside the closing block", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [demoAgentRow, withConfirm(confirmFor("rev-1", "demo-agent --serve"))]) });
    const consent = rowById(view.root, consentRow.id);
    consent.dispatch("click");
    assert.equal(view.document.activeElement, consent.querySelector(".agents-inline"), "focus entered the block");
    view.receive({ t: "agents", snapshot: snapshotOf(2, [demoAgentRow, withConfirm(confirmFor("rev-2", "demo-agent --other-flag"))]) });
    assert.equal(
      view.document.activeElement,
      rowById(view.root, consentRow.id),
      "focus that was inside the vanishing block returns to its row instead of being lost",
    );
  });

  it("WR-03: an unchanged revision keeps the block open and grants the revision the user opened", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [demoAgentRow, withConfirm(confirmFor("rev-1", "demo-agent --serve"))]) });
    rowById(view.root, consentRow.id).dispatch("click");
    view.receive({ t: "agents", snapshot: snapshotOf(2, [demoAgentRow, { ...withConfirm(confirmFor("rev-1", "demo-agent --serve")), label: "Grant access… (renamed)" }]) });
    const block = rowById(view.root, consentRow.id).querySelector(".agents-inline")!;
    assert.ok(!block.hasAttribute("hidden"), "an unrelated patch leaves the open block alone");
    block.querySelector(".agents-inline-action")!.dispatch("click");
    assert.deepEqual(intentsSent(view, "agents/consent"), [
      { command: "agents/consent", agentName: "demo-agent", revision: "rev-1" },
    ]);
  });

  it("WR-04: a row identity containing whitespace still yields a whitespace-free, unique, resolvable label id", () => {
    const spaced: AgentsRowView = {
      id: "session:demo-agent:/home/me/My Project:s 1", type: "session", level: 2,
      label: "Fix build", source: "local",
      agentName: "demo-agent", cwd: "/home/me/My Project", sessionId: "s 1",
      confirm: {
        kind: "forget", prompt: "Forget it?", facts: [], notes: [],
        confirmLabel: "Forget session", cancelLabel: "Keep session", revision: "r",
      },
    };
    const other: AgentsRowView = { ...spaced, id: "session:demo-agent:/home/me/My Project:s 2", sessionId: "s 2" };
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [demoAgentRow, spaced, other]) });
    const labelIds = [spaced, other].map(row => rowById(view.root, row.id).querySelector(".row-label")!.id);
    for (const id of labelIds) assert.match(id, /^\S+$/, "no whitespace in a DOM id");
    assert.notEqual(labelIds[0], labelIds[1], "ids are unique per row");
    rowById(view.root, spaced.id).dispatch("contextmenu");
    const menuItem = rowById(view.root, spaced.id).querySelectorAll(".row-menu-item")
      .find(item => item.textContent === "Forget Session");
    assert.ok(menuItem, "the local row offers Forget");
    menuItem.dispatch("click");
    const block = rowById(view.root, spaced.id).querySelector(".agents-inline")!;
    assert.equal(block.getAttribute("aria-labelledby"), labelIds[0], "the group is labelled by its row's label id");
  });
});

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
      .find((b) => b.getAttribute("aria-label") === "Forget Session")!;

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
      ["Copy Session ID", "Forget Session"]);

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

  it("Test 7: aria and the style contract hold (status roles, token-only styles, bounded facts)", () => {
    const view = boot([agentRow, { ...liveSessionRow, status: { tone: "error", text: "Copy failed." } }, { ...localSessionRow, status: { tone: "info", text: "Copied" } }]);
    const statuses = view.root.querySelectorAll(".row-status");
    assert.equal(statuses.length, 2, "one status per affected row");
    for (const status of statuses) assert.equal(status.getAttribute("role"), "status");
    const agent = rowById(view.root, "agent:claude");
    assert.equal(agent.getAttribute("role"), "treeitem");
    assert.equal(agent.getAttribute("aria-level"), "1");

    assert.ok(AGENTS_STYLES.includes(".agents-inline"));
    assert.ok(AGENTS_STYLES.includes(".agents-inline-action"));
    assert.ok(AGENTS_STYLES.includes(".agents-inline-cancel"));
    assert.ok(AGENTS_STYLES.includes(".row-status"));
    assert.ok(AGENTS_STYLES.includes("forced-colors: active"));
    assert.ok(AGENTS_STYLES.includes("prefers-reduced-motion: reduce"));
    assert.ok(AGENTS_STYLES.includes("max-height: 200px"));
    assert.ok(AGENTS_STYLES.includes("min-height: var(--ui-control-height)"));
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(AGENTS_STYLES), "no hex literals");
    const accentLines = AGENTS_RULES.split("\n").filter((line) => line.includes("var(--ui-accent)"));
    assert.equal(accentLines.length, 1, "the accent token appears once");
    assert.match(accentLines[0], /\[data-kind="consent"\] \.agents-inline-action/,
      "the accent is reserved for the consent grant button");
  });
});
