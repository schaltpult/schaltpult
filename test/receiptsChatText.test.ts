// The shared receipt settlement compares a send's text with the text of the
// chat the send belongs to, never with the box of another chat.

import assert from "node:assert/strict";
import { createReceiptsFeature } from "../src/client/receipts.js";
import { receiptsFeatureCtx } from "./support/receiptsFeatureFixture.js";
import type { LocalHostMessage } from "../src/client/commandBridge.js";
import type { SubmissionState } from "../src/client/composerSubmission.js";

function setup(composerText: (chatId: string) => string | undefined, currentChatId: string) {
  const local: LocalHostMessage[] = [];
  const session = {
    selection: { kind: "present" as const, projectId: "p", canonicalDir: "/p" },
    currentChatId: currentChatId as string | undefined,
  };
  const feature = createReceiptsFeature(receiptsFeatureCtx({
    composer: { text: composerText, focusEnd: () => {} },
    session,
    deliverLocal: message => { local.push(message); },
  }));
  feature.mount();
  feature.noteInstall();
  return { feature, local };
}

const statesFor = (local: readonly LocalHostMessage[], chatId: string): SubmissionState[] =>
  local.flatMap(frame => frame.t === "submission-state" && frame.chatId === chatId ? [frame.state] : []);

describe("receipts feature: the send's own chat text", () => {
  it("accepts an unchanged send in another chat whose box is not displayed", () => {
    const f = setup(chatId => chatId === "a" ? "sent text" : "another box", "b");
    f.feature.noteSend("a", "a1", "sent text");
    f.feature.handleMessage({ t: "receipt", chatId: "a", actionId: "a1", outcome: "sent" });
    assert.deepEqual(statesFor(f.local, "a"), ["accepted"]);
  });

  it("does not accept a changed text in the send's chat because another chat holds the old text", () => {
    const f = setup(chatId => chatId === "a" ? "changed text" : "sent text", "b");
    f.feature.noteSend("a", "a1", "sent text");
    f.feature.handleMessage({ t: "receipt", chatId: "a", actionId: "a1", outcome: "accepted" });
    assert.deepEqual(statesFor(f.local, "a"), ["refused"]);
  });

  it("keeps the displayed chat's comparison unchanged", () => {
    let text = "do it";
    const f = setup(chatId => chatId === "c" ? text : undefined, "c");
    f.feature.noteSend("c", "a1", "do it");
    f.feature.handleMessage({ t: "receipt", chatId: "c", actionId: "a1", outcome: "accepted" });
    assert.deepEqual(statesFor(f.local, "c"), ["accepted"]);
    text = "newer";
    f.feature.noteSend("c", "a2", "do it");
    f.feature.handleMessage({ t: "receipt", chatId: "c", actionId: "a2", outcome: "accepted" });
    assert.deepEqual(statesFor(f.local, "c"), ["accepted", "refused"]);
  });

  it("answers the sends of two chats, whichever came last", () => {
    const f = setup(chatId => chatId === "a" ? "first" : "second", "b");
    f.feature.noteSend("a", "a1", "first");
    f.feature.noteSend("b", "b1", "second");
    f.feature.handleMessage({ t: "receipt", chatId: "a", actionId: "a1", outcome: "accepted" });
    f.feature.handleMessage({ t: "receipt", chatId: "b", actionId: "b1", outcome: "accepted" });
    assert.deepEqual([statesFor(f.local, "a"), statesFor(f.local, "b")], [["accepted"], ["accepted"]]);
  });
});
