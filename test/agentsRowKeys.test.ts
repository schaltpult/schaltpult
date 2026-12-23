// F33: the row's keydown handler owns row keys only; keydowns from controls
// inside the row (Forget, Cancel, Grant) must keep their native behaviour.

import assert from "node:assert/strict";
import { agentsRenderer, type Element as FakeElement } from "./support/fakeDom.js";
import type { AgentsRowConfirm, AgentsRowView, AgentsSnapshot } from "../src/agentsView/contract.js";

const agentRow: AgentsRowView = {
  id: "agent:demo-agent", type: "agent", level: 1, label: "Demo Agent",
  expanded: true, agentName: "demo-agent",
};
const forgetConfirm: AgentsRowConfirm = {
  kind: "forget",
  prompt: "Forget 'Session s1' from local history?",
  facts: [], notes: [],
  confirmLabel: "Forget session",
  cancelLabel: "Cancel forget",
};
const consentConfirm: AgentsRowConfirm = {
  kind: "consent",
  prompt: "Allow demo-agent to list its saved sessions?",
  facts: [{ label: "Runs", value: "demo-agent --serve", mono: true }],
  notes: [],
  confirmLabel: "Grant discovery access",
  cancelLabel: "Cancel grant",
  revision: "rev-1",
};
const sessionRow: AgentsRowView = {
  id: "session:demo-agent:/ws:s1", type: "session", level: 2,
  label: "Session s1", source: "local",
  agentName: "demo-agent", cwd: "/ws", sessionId: "s1",
  confirm: forgetConfirm,
};
const consentRow: AgentsRowView = {
  id: "agent:demo-agent:consent", type: "hint", level: 2,
  label: "Grant access…", commandHint: "schaltpult.grantAgentAccess",
  agentName: "demo-agent", confirm: consentConfirm,
};

const snapshotOf = (rows: readonly AgentsRowView[]): AgentsSnapshot =>
  ({ rev: 1, rows, focusedRowId: null });

function rowById(root: FakeElement, id: string): FakeElement {
  const row = root.find((el) => el.dataset.rowId === id);
  assert.ok(row, `row ${id} rendered`);
  return row!;
}

function intentsSent(view: { sent: Record<string, unknown>[] }, command: string): Record<string, unknown>[] {
  return view.sent.filter((m) => m.command === command);
}

describe("agents row keydown target guard (F33)", () => {
  it("Enter and Space from inline Forget, Cancel and Grant buttons are not consumed by the row", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf([agentRow, sessionRow, consentRow]) });

    const session = rowById(view.root, sessionRow.id);
    session.querySelectorAll(".icon-btn")
      .find((b) => b.getAttribute("aria-label") === "Forget Session")!.dispatch("click");
    const block = session.querySelector(".agents-inline")!;
    for (const buttonClass of [".agents-inline-action", ".agents-inline-cancel"]) {
      const button = block.querySelector(buttonClass)!;
      for (const key of ["Enter", " "]) {
        const prevented = button.dispatchBubbling("keydown", { key });
        assert.equal(prevented, false, `${key} on ${buttonClass} keeps its default action`);
      }
    }
    assert.equal(intentsSent(view, "agents/open-session").length, 0, "session row never activates from its controls");

    const consent = rowById(view.root, consentRow.id);
    consent.dispatch("click");
    const grantBlock = consent.querySelector(".agents-inline")!;
    for (const key of ["Enter", " "]) {
      const prevented = grantBlock.querySelector(".agents-inline-action")!.dispatchBubbling("keydown", { key });
      assert.equal(prevented, false, `${key} on the Grant button keeps its default action`);
    }
  });

  it("Arrow, Home and End still navigate from the row itself", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf([agentRow, sessionRow, consentRow]) });
    const session = rowById(view.root, sessionRow.id);
    assert.equal(session.dispatch("keydown", { key: "End" }), true, "End handled by the row");
    assert.equal(view.document.activeElement, rowById(view.root, consentRow.id));
    assert.equal(session.dispatch("keydown", { key: "Home" }), true, "Home handled by the row");
    assert.equal(view.document.activeElement, rowById(view.root, agentRow.id));
  });
});
