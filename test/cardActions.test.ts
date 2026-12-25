// What the menu of a conversation offers, in every client.

import assert from "node:assert/strict";
import { cardActions } from "../src/agentOverview/cardActions.js";

describe("the actions of a conversation", () => {
  const ids = (card: Parameters<typeof cardActions>[0]): readonly string[] => cardActions(card).map(({ id }) => id);

  it("offers only what the server permits, and always the next question", () => {
    assert.deepEqual(ids({ permittedActions: [], unread: false }), ["next-input"]);
    assert.deepEqual(ids({ permittedActions: ["stop-and-close", "cancel-turn", "rename"], unread: false }), ["rename", "cancel-turn", "stop-and-close", "next-input"]);
  });

  it("follows the unread mark and the pin", () => {
    const permittedActions = ["mark-unread", "pin"] as const;
    assert.deepEqual(cardActions({ permittedActions, unread: false }).map(({ label }) => label), ["Mark as unread", "Pin conversation to the top", "Go to next conversation needing input"]);
    assert.deepEqual(cardActions({ permittedActions, unread: true, pinned: true }).map(({ label }) => label), ["Unpin conversation", "Go to next conversation needing input"]);
  });
});
