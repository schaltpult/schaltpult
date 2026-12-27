// What a web view may ask about scheduled messages: exact shapes, only in the
// chat view, only for the chat it shows.

import assert from "node:assert/strict";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";

const STATE: PanelHostState = {
  view: "show-chat", chatId: "c1", live: true, crashed: false, openChatIds: ["c1"],
  pendingCloseChatId: undefined, pendingForm: undefined, pendingRemoveAgent: undefined, authFlow: undefined, pendingInteractions: [],
} as PanelHostState;

describe("send later: intents", () => {
  const accepted = (raw: Record<string, unknown>, state = STATE) => validatePanelIntent(raw, state).accepted;

  it("accepts a time on a send, and refuses what is no instant", () => {
    const send = { command: "chat/send", chatId: "c1", text: "later" };
    const result = validatePanelIntent({ ...send, sendAt: 1_800_000_000_000 }, STATE);
    assert.ok(result.accepted);
    assert.equal((result.intent as { sendAt?: number }).sendAt, 1_800_000_000_000);
    for (const sendAt of ["1800000000000", -1, 1.5, Number.NaN, Infinity, null]) assert.equal(accepted({ ...send, sendAt }), false, String(sendAt));
  });

  it("changes a scheduled row by text, time or both", () => {
    const update = { command: "chat/queue-update", chatId: "c1", id: "q-1" };
    assert.equal(accepted({ ...update, text: "new" }), true);
    assert.equal(accepted({ ...update, sendAt: 1_800_000_000_000 }), true);
    assert.equal(accepted(update), false, "no change");
    assert.equal(accepted({ ...update, text: "  " }), false);
    assert.equal(accepted({ ...update, text: "x".repeat(100_001) }), false);
    assert.equal(accepted({ ...update, id: "", text: "new" }), false);
    assert.equal(accepted({ ...update, chatId: "other", text: "new" }), false);
    assert.equal(accepted({ ...update, text: "new" }, { ...STATE, view: "welcome" }), false);
  });

  it("sends a scheduled row by its id", () => {
    assert.equal(accepted({ command: "chat/queue-send", chatId: "c1", id: "q-1" }), true);
    assert.equal(accepted({ command: "chat/queue-send", chatId: "c1" }), false);
  });

  it("takes the three ways to go on after a usage limit", () => {
    const auto = { command: "chat/limit-auto", chatId: "c1" };
    for (const mode of ["off", "short", "any"]) assert.equal(accepted({ ...auto, mode }), true, mode);
    for (const mode of [undefined, true, "all"]) assert.equal(accepted({ ...auto, mode }), false, String(mode));
    assert.equal(accepted({ ...auto, mode: "any", chatId: "other" }), false);
  });

  it("answers the offer after a usage limit, with a time or without", () => {
    const go = { command: "chat/limit-continue", chatId: "c1" };
    assert.equal(accepted(go), true);
    const timed = validatePanelIntent({ ...go, sendAt: 1_800_000_000_000 }, STATE);
    assert.ok(timed.accepted);
    assert.deepEqual(timed.intent, { ...go, sendAt: 1_800_000_000_000 });
    for (const sendAt of ["soon", -1, 1.5, null]) assert.equal(accepted({ ...go, sendAt }), false, String(sendAt));
    assert.equal(accepted({ ...go, text: "forged" }), false);
    assert.equal(accepted({ ...go, chatId: "other" }), false);
    assert.equal(accepted({ command: "chat/limit-dismiss", chatId: "c1" }), true);
    assert.equal(accepted({ command: "chat/limit-dismiss", chatId: "c1" }, { ...STATE, view: "welcome" }), false);
  });
});
