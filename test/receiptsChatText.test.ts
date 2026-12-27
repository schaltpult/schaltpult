// The shared receipt settlement compares a send's text with the text of the
// chat the send belongs to, never with the box of another chat.

import assert from "node:assert/strict";
import { createReceiptsFeature } from "../src/client/receipts.js";
import type { MessageSurface } from "../src/client/ports.js";
import { createEmitter } from "../src/util/emitter.js";

function setup(composerText: (chatId: string) => string | undefined, currentChatId: string) {
  const local: Record<string, unknown>[] = [];
  const sessionStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
  const session = {
    selection: { kind: "present" as const, projectId: "p", canonicalDir: "/p" },
    currentChatId: currentChatId as string | undefined,
  };
  const feature = createReceiptsFeature({
    messages: { entries: () => [], clear: () => {} } satisfies Pick<MessageSurface, "entries" | "clear">,
    createViews: () => ({ renderDelivery: () => {}, renderRejected: () => {}, clearRestoring: () => {} }),
    composer: { text: composerText as unknown as () => string | undefined, focusEnd: () => {} },
    showEnded: () => () => {},
    session,
    lastOverviewSnapshot: () => undefined,
    setDisplay: () => {},
    setSelectionTitle: () => {},
    postToHost: () => {},
    deliverLocal: message => { local.push(message); },
    requestRootActivation: () => true,
    disposeChatView: () => {},
    forgetRevision: () => {},
    bridge: createEmitter<[unknown]>({ snapshot: false }),
    sessionStorage,
    localStatus: { raise: () => undefined, clear: () => false },
  });
  feature.mount();
  feature.noteInstall();
  return { feature, local };
}

const statesFor = (local: readonly Record<string, unknown>[], chatId: string): unknown[] =>
  local.filter(frame => frame.t === "submission-state" && frame.chatId === chatId).map(frame => frame.state);

describe("receipts feature: the send's own chat text", () => {
  it("accepts an unchanged send in another chat whose box is not displayed", () => {
    const f = setup(chatId => chatId === "a" ? "sent text" : "another box", "b");
    f.feature.noteSend("a", "a1", "sent text");
    f.feature.handleMessage({ t: "receipt", chatId: "a", actionId: "a1", outcome: "sent" } as never);
    assert.deepEqual(statesFor(f.local, "a"), ["accepted"]);
  });

  it("does not accept a changed text in the send's chat because another chat holds the old text", () => {
    const f = setup(chatId => chatId === "a" ? "changed text" : "sent text", "b");
    f.feature.noteSend("a", "a1", "sent text");
    f.feature.handleMessage({ t: "receipt", chatId: "a", actionId: "a1", outcome: "accepted" } as never);
    assert.deepEqual(statesFor(f.local, "a"), ["refused"]);
  });

  it("keeps the displayed chat's comparison unchanged", () => {
    let text = "do it";
    const f = setup(chatId => chatId === "c" ? text : undefined, "c");
    f.feature.noteSend("c", "a1", "do it");
    f.feature.handleMessage({ t: "receipt", chatId: "c", actionId: "a1", outcome: "accepted" } as never);
    assert.deepEqual(statesFor(f.local, "c"), ["accepted"]);
    text = "newer";
    f.feature.noteSend("c", "a2", "do it");
    f.feature.handleMessage({ t: "receipt", chatId: "c", actionId: "a2", outcome: "accepted" } as never);
    assert.deepEqual(statesFor(f.local, "c"), ["accepted", "refused"]);
  });

  it("answers the sends of two chats, whichever came last", () => {
    const f = setup(chatId => chatId === "a" ? "first" : "second", "b");
    f.feature.noteSend("a", "a1", "first");
    f.feature.noteSend("b", "b1", "second");
    f.feature.handleMessage({ t: "receipt", chatId: "a", actionId: "a1", outcome: "accepted" } as never);
    f.feature.handleMessage({ t: "receipt", chatId: "b", actionId: "b1", outcome: "accepted" } as never);
    assert.deepEqual([statesFor(f.local, "a"), statesFor(f.local, "b")], [["accepted"], ["accepted"]]);
  });
});
