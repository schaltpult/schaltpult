// 8F1 (R-3): the two pure leaf projections extracted from main.ts. No DOM,
// no transport: both are data in, value out.

import assert from "node:assert/strict";
import type { CardSummary, OverviewSnapshot } from "../src/agentOverview/contract.js";
import { chatTitleOf } from "../src/client/overviewLookup.js";
import { projectDisplayName } from "../src/webapp/projectName.js";

function card(chatId: string, title: string): CardSummary {
  return {
    chatId,
    title,
    agentDisplayName: "Agent",
    agentKey: "agent",
    directoryLabel: "project",
    directoryFull: "/project",
    primary: "ready",
    unread: false,
    draft: false,
    permittedActions: [],
  };
}

const snapshot: OverviewSnapshot = {
  overviewRev: 1,
  selection: { t: "none" },
  cards: [card("c1", "First"), card("c2", "")],
  counts: { open: 2 },
};

describe("webapp split leaf helpers", () => {
  it("projectDisplayName prefers the saved name and falls back to the folder basename", () => {
    assert.equal(projectDisplayName([{ id: "p1", displayName: "Saved" }], "p1", "/tmp/other"), "Saved");
    assert.equal(projectDisplayName([], "p1", "/a/b/c"), "c");
    assert.equal(projectDisplayName([], "p1", "C:\\x\\y"), "y");
    assert.equal(projectDisplayName([], "p1", undefined), "");
  });

  it("chatTitleOf reads the card title from the current snapshot only", () => {
    assert.equal(chatTitleOf(snapshot, "c1"), "First");
    assert.equal(chatTitleOf(snapshot, "c2"), "");
    assert.equal(chatTitleOf(snapshot, "missing"), undefined);
    assert.equal(chatTitleOf(undefined, "c1"), undefined);
  });
});
