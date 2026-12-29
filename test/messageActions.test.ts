// Messages refactor 3A: message/action dispatch and intent field validators.
import assert from "node:assert/strict";
import { createCenterHarness } from "./support/messageCenterFixture.js";
import { DETAILS_ACTION_ID, OPEN_CHAT_ACTION_ID, dispatchMessageAction, offersAction } from "../src/messages/messageActions.js";
import { parseMessageAction, parseMessageDismiss } from "../src/messages/messageIntents.js";
import type { UserMessage } from "../src/messages/model.js";
import { MAX_MESSAGE_ACTION_ID_LENGTH, MAX_MESSAGE_KEY_LENGTH } from "../src/messages/model.js";

function fixture(start = 1_000_000) {
  return createCenterHarness({ now: start });
}

const APP = { kind: "app" } as const;
const CHAT = (chatId: string, childId?: string) => ({ kind: "chat", chatId, ...(childId === undefined ? {} : { childId }) }) as const;

describe("message/action dispatch (3A)", () => {
  it("offersAction: listed ids, and details only with a diagnosticRef", () => {
    const f = fixture();
    const plain = f.center.raise("agent.auth-required", CHAT("c1"), { agent: "A" }, { actions: [{ id: "retry", label: "Retry" }] })!;
    assert.equal(offersAction(plain, "retry"), true);
    assert.equal(offersAction(plain, "other"), false);
    assert.equal(offersAction(plain, DETAILS_ACTION_ID), false);
    const withRef = f.center.raise("agent.auth-required", CHAT("c2"), { agent: "A" }, { diagnosticRef: 4 })!;
    assert.equal(offersAction(withRef, DETAILS_ACTION_ID), true);
  });

  it("runs the details handler for a message that offers it, and nothing else", () => {
    const f = fixture();
    const message = f.center.raise("agent.auth-required", CHAT("c1"), { agent: "A" }, {
      diagnosticRef: 4,
      actions: [{ id: "retry", label: "Retry" }],
    })!;
    const opened: UserMessage[] = [];
    const table = { details: (m: UserMessage) => { opened.push(m); } };
    assert.equal(dispatchMessageAction(f.center, message.key, "details", table), true);
    assert.equal(opened.length, 1);
    assert.equal(opened[0]!.key, message.key);
    assert.equal(dispatchMessageAction(f.center, message.key, "retry", table), false, "no handler for it yet");
    assert.equal(dispatchMessageAction(f.center, message.key, "forged", table), false);
    assert.equal(dispatchMessageAction(f.center, "unknown", "details", table), false);
    assert.equal(opened.length, 1);
  });

  it("open-chat is offered for a chat-scoped message and focuses the chat that raised it", () => {
    const f = fixture();
    const message = f.center.raise("turn.stalled", CHAT("c7"), { secondsSinceProgress: 400, thresholdSeconds: 300 })!;
    const app = f.center.raise("connection.reconnecting", APP)!;
    assert.equal(offersAction(message, OPEN_CHAT_ACTION_ID), true);
    assert.equal(offersAction(app, OPEN_CHAT_ACTION_ID), false, "an app message has no chat");
    const opened: string[] = [];
    const table = { details: () => {}, openChat: (m: UserMessage) => { opened.push(m.key); } };
    assert.equal(dispatchMessageAction(f.center, message.key, OPEN_CHAT_ACTION_ID, table), true);
    assert.deepEqual(opened, [message.key]);
    assert.equal(dispatchMessageAction(f.center, message.key, OPEN_CHAT_ACTION_ID, { details: () => {} }), false, "a surface without it");
  });
});
describe("message intent fields (3A)", () => {
  it("message/dismiss: bounded key, optional non-negative integer episode", () => {
    assert.deepEqual(parseMessageDismiss({ key: "k" }), { ok: true, fields: { key: "k" } });
    assert.deepEqual(parseMessageDismiss({ key: "k", episode: 0 }), { ok: true, fields: { key: "k", episode: 0 } });
    assert.equal(parseMessageDismiss({ key: "k".repeat(MAX_MESSAGE_KEY_LENGTH) }).ok, true);
    for (const bad of [
      {}, { key: "" }, { key: 1 }, { key: "k".repeat(MAX_MESSAGE_KEY_LENGTH + 1) }, { key: "a\nb" },
      { key: "k", episode: -1 }, { key: "k", episode: 1.5 }, { key: "k", episode: "1" }, { key: "k", episode: Number.MAX_SAFE_INTEGER + 1 },
    ]) assert.equal(parseMessageDismiss(bad).ok, false, JSON.stringify(bad));
  });

  it("message/action: bounded key and action id", () => {
    assert.deepEqual(parseMessageAction({ key: "k", actionId: "details" }), { ok: true, fields: { key: "k", actionId: "details" } });
    for (const bad of [
      {}, { key: "k" }, { actionId: "a" }, { key: "k", actionId: "" }, { key: "k", actionId: 3 },
      { key: "k", actionId: "a".repeat(MAX_MESSAGE_ACTION_ID_LENGTH + 1) }, { key: "", actionId: "a" },
    ]) assert.equal(parseMessageAction(bad).ok, false, JSON.stringify(bad));
  });
});
