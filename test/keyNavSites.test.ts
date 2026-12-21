// Characterisation of the per-site keyboard wiring ported to stepIndex: the
// expected results below are the OLD inline formulas (transcribed from HEAD),
// computed independently of stepIndex, and asserted through the real
// components on the shared fake DOM.

import assert from "node:assert/strict";
import type { AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";
import { agentsRenderer, Element } from "./support/fakeDom.js";

const NAV_KEYS = ["ArrowDown", "ArrowUp", "Home", "End"] as const;
const OTHER_KEYS = ["a", "PageDown"]; // characters, not activation keys
const ALL_KEYS = [...NAV_KEYS, ...OTHER_KEYS];

const agentRow: AgentsRowView = {
  id: "agent:claude", type: "agent", level: 1, label: "Claude",
  expanded: true, agentName: "claude",
};

function sessionRow(index: number): AgentsRowView {
  return {
    id: `session:claude:/ws:s${index}`, type: "session", level: 2,
    label: `Session ${index}`, source: "local",
    agentName: "claude", cwd: "/ws", sessionId: `s${index}`,
  };
}

function agentsSnapshot(rows: readonly AgentsRowView[]): AgentsSnapshot {
  return { rev: 1, rows, focusedRowId: null };
}

function rowById(root: Element, id: string): Element {
  const row = root.find((el) => el.dataset.rowId === id);
  assert.ok(row, `row ${id} rendered`);
  return row!;
}

describe("keyNav site characterisation — agents rowKeys", () => {

  it("a row outside the visible order moves Down to the first row and ignores Up", () => {
    const view = agentsRenderer();
    const hiddenChild = sessionRow(1);
    view.receive({ t: "agents", snapshot: agentsSnapshot([{ ...agentRow, expanded: false }, hiddenChild]) });
    const hidden = rowById(view.root, hiddenChild.id);
    assert.ok(hidden.hasAttribute("hidden"), "the child is hidden under the collapsed agent");
    hidden.focus();

    hidden.dispatch("keydown", { key: "ArrowUp" });
    assert.strictEqual(view.document.activeElement, hidden, "Up from an index of -1 does nothing");
    hidden.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(view.document.activeElement?.dataset.rowId, agentRow.id, "Down from -1 focuses the first row");
  });
});
