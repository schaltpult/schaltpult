// Extracted from ./agentsViewRenderer.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 13-03 full renderer suite: boots the COMPILED agents bundle via the shared
// fakeDom harness (never a private stub — AGENTS.md mandate) and pins the
// renderer-side AV-03..AV-15 truths. No fixture spawns a child process, so
// the suite holds no leaked handles and exits on its own.

import assert from "node:assert/strict";
import { AGENTS_STYLES } from "../src/webview/agentsStyles.js";
import { agentsRenderer, Element } from "./support/fakeDom.js";
import type { AgentsRowConfirm, AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";

const agentRow: AgentsRowView = {
  id: "agent:claude", type: "agent", level: 1, label: "Claude",
  description: "acpgui", tooltip: "Claude\nHistory folder: /ws",
  expanded: true, agentName: "claude",
};
const localSessionRow: AgentsRowView = {
  id: "session:claude:/ws:s2", type: "session", level: 2,
  label: "Fix build", description: "1h ago — Earlier messages unavailable", source: "local",
  agentName: "claude", cwd: "/ws", sessionId: "s2",
};

const snapshotOf = (rev: number, rows: readonly AgentsRowView[], focusedRowId: string | null = null): AgentsSnapshot =>
  ({ rev, rows, focusedRowId });

function rowById(root: Element, id: string): Element {
  const row = root.find((el) => el.dataset.rowId === id);
  assert.ok(row, `row ${id} rendered`);
  return row;
}

describe("agentsViewRenderer (compiled bundle via shared fakeDom)", () => {

  it("chevron orientation: expanded rows rotate to 90deg, collapsed stay at 0deg; hint rows (.row-icon) untouched", () => {
    const expandedMatch = AGENTS_STYLES.match(/\.agents-row\.expanded > \.row-chevron\s*\{([^}]*)\}/);
    const collapsedMatch = AGENTS_STYLES.match(/\.agents-row:not\(\.expanded\) > \.row-chevron\s*\{([^}]*)\}/);
    assert.ok(expandedMatch, "expanded-row chevron rule exists");
    assert.ok(collapsedMatch, "not-expanded chevron rule exists");
    assert.ok(expandedMatch[1].includes("rotate(90deg)"), "expanded chevron rotated to 90deg");
    assert.ok(collapsedMatch[1].includes("rotate(0deg)"), "collapsed chevron at 0deg");
    // Selectors target only .row-chevron — .row-icon spans on hint rows must not be rotated.
    assert.ok(!/\.row-icon/.test(expandedMatch[0]) && !/\.row-icon/.test(collapsedMatch[0]));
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

  const boot = (rows: readonly AgentsRowView[]) => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, rows) });
    return view;
  };
  const forgetButton = (view: ReturnType<typeof agentsRenderer>, id = confirmRow.id): Element =>
    rowById(view.root, id).querySelectorAll(".icon-btn")
      .find((b) => b.getAttribute("aria-label") === "Forget Session")!;

  it("Test 6b (57-10): closing a forget block makes its row the roving owner, and a removed row hands focus to its agent", () => {
    // Real Chromium: a session row's actions are visibility-hidden until the row
    // is hovered or the roving owner, so a pointer that left the row while the
    // block was open made the Forget action unfocusable after Cancel.
    const cancelView = boot([agentRow, confirmRow]);
    forgetButton(cancelView).dispatch("click");
    rowById(cancelView.root, confirmRow.id).querySelector(".agents-inline-cancel")!.dispatch("click");
    assert.ok(rowById(cancelView.root, confirmRow.id).classList.contains("focused"), "the row owns the roving focus");
    assert.equal(cancelView.document.activeElement, forgetButton(cancelView), "focus returns to the action");

    // Confirm, then the host removes the row: focus held inside it (the action)
    // falls back to the parent agent row instead of being lost.
    const view = boot([agentRow, confirmRow]);
    forgetButton(view).dispatch("click");
    rowById(view.root, confirmRow.id).querySelector(".agents-inline-action")!.dispatch("click");
    assert.equal(view.document.activeElement, forgetButton(view), "focus rests on the row action after the confirm");
    view.receive({ t: "agents", snapshot: snapshotOf(2, [agentRow]) });
    assert.equal(view.document.activeElement?.dataset.rowId, "agent:claude", "focus falls back to the parent agent row");
  });
});
