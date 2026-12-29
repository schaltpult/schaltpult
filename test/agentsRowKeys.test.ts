// F33: the row's keydown handler owns row keys only; keydowns from controls
// inside the row (Forget, Cancel, Grant) must keep their native behaviour.

import assert from "node:assert/strict";
import { agentsRenderer } from "./support/fakeDom.js";
import type { AgentsRowConfirm, AgentsRowView } from "../src/agentsView/contract.js";
import {
  agentRow as agentRowFixture,
  agentsSnapshot,
  hintRow,
  intentsSent,
  localSessionRow,
  rowById,
} from "./support/agentsViewFixtures.js";

const agentRow: AgentsRowView = agentRowFixture({
  id: "agent:demo-agent", label: "Demo Agent", agentName: "demo-agent",
  description: undefined, tooltip: undefined,
});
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
const sessionRow: AgentsRowView = localSessionRow({
  id: "session:demo-agent:/ws:s1", label: "Session s1",
  description: undefined, agentName: "demo-agent", sessionId: "s1",
  confirm: forgetConfirm,
} as Partial<AgentsRowView>);
const consentRow: AgentsRowView = hintRow({
  id: "agent:demo-agent:consent", agentName: "demo-agent", confirm: consentConfirm,
});

const snapshotOf = (rows: readonly AgentsRowView[]) => agentsSnapshot({ rev: 1, rows });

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
});
