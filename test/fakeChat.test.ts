import assert from "node:assert/strict";
import { completeChat, fakeChat } from "./support/fakeChat.js";

describe("fakeChat typed defaults (SUP-F13)", () => {
  it("fills omitted members with type-correct safe defaults", () => {
    const chat = completeChat({});
    assert.deepEqual(chat.childNodes(), []);
    assert.deepEqual(chat.pendingInteractions(), []);
    assert.deepEqual(chat.answeredPermissions(), []);
    assert.deepEqual(chat.answeredElicitations(), []);
    assert.equal(chat.firstPromptPending(), true);
    assert.deepEqual(chat.queuedPromptText("q1"), { found: false });
    assert.equal(chat.redactText("secret"), "secret");
    assert.equal(chat.requestInFlight(), false);
    assert.equal(chat.sendNowOffered(), false);
    assert.equal(chat.sendNowDefault(), false);
    assert.equal(chat.state().lifecycle.phase, "ready");
    assert.equal(chat.state().turn.phase, "idle");
    assert.equal(chat.turnIdentity().status, "absent");
  });

  it("keeps overrides and appends the prompt-failed notice through the real sink", () => {
    const notices: string[] = [];
    const chat = completeChat({ appendNotice: (text: string) => { notices.push(text); } });
    chat.reportPromptFailure(new Error("boom"), "local detail");
    assert.deepEqual(notices, ["prompt failed: local detail"]);
    const overridden = fakeChat({ childNodes: () => [], sessionTitle: () => "Named" });
    assert.equal(overridden.sessionTitle(), "Named");
    assert.equal(overridden.firstPromptPending(), true);
  });
});
