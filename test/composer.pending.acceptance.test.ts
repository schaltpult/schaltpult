// 51-06 (COMP-01, QUEUE-02/04): the browser-only acceptance boundary and input-less slash commands.

import assert from "node:assert/strict";
import { byRole, textOf } from "./support/fakeDom.js";
import { settle } from "./support/ticks.js";
import { disposeChatMounts } from "./support/chatMountHarness.js";
import {
  composerEl, enter, frames, inputOf, ITEM_A, ITEM_B, ITEM_C, liveOf, mountChat, pushQueue, rowsOf, sendButton,
  stripOf, type, type Mounted, type QueuedItem,
} from "./support/composerPendingFixture.js";

afterEach(disposeChatMounts);

describe("51-06 shared acceptance boundary (COMP-01)", () => {
  it("a busy Enter keeps the text pending until the host accepts it", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true });
    const input = inputOf(mounted.root);
    type(input, "second");
    enter(input);

    const sends = frames(mounted, "chat/send");
    assert.equal(sends.length, 1, "one chat/send at emit");
    assert.equal(sends[0]!.text, "second");
    assert.equal(input.value, "second", "the captured text stays until acceptance");
    assert.equal(composerEl(mounted.root).dataset.submission, "pending");
    assert.equal(input.readOnly, true, "the captured text cannot drift while pending");
    assert.equal(input.getAttribute("aria-readonly"), "true");
    const button = sendButton(mounted.root);
    assert.equal(button.getAttribute("aria-busy"), "true");
    assert.equal(button.getAttribute("aria-disabled"), "true");
    assert.equal(button.disabled, false, "never the native disabled property");
  });

  it("treats whitespace-only text as empty until an attachment is present, and never trims other text", () => {
    const mounted = mountChat({ sharedQueue: true });
    const input = inputOf(mounted.root);
    type(input, " \t\n ");
    enter(input);
    assert.equal(frames(mounted, "chat/send").length, 0, "whitespace alone emits nothing");

    mounted.update({ t: "chat-attachments", chatId: "c", supported: true, attachments: [{ id: "a1", name: "notes.txt", kind: "file" }] });
    enter(input);
    const sends = frames(mounted, "chat/send");
    assert.equal(sends.length, 1);
    assert.equal(sends[0]!.text, " \t\n ", "the text is sent unchanged");
    assert.deepEqual(sends[0]!.attachmentIds, ["a1"]);

    mounted.update({ t: "submission-state", chatId: "c", state: "accepted" });
    type(input, "  hello  ");
    enter(input);
    assert.equal(frames(mounted, "chat/send").at(-1)!.text, "  hello  ");
  });

  it("a second activation while pending sends nothing", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true });
    const input = inputOf(mounted.root);
    type(input, "second");
    enter(input);
    enter(input);
    sendButton(mounted.root).click();
    assert.equal(frames(mounted, "chat/send").length, 1, "repeat Enter and Send add no frame");
    assert.equal(frames(mounted, "chat/cancel-turn").length, 0, "the pending control is inert");
  });

  it("accepted clears the captured text and chips once and restores editability", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "chat-attachments", chatId: "c", supported: true, attachments: [{ id: "a1", name: "shot.png", image: true }] });
    assert.ok(byRole(mounted.root, "attachment-row"), "a chip is present before the send");
    const input = inputOf(mounted.root);
    type(input, "second");
    enter(input);

    mounted.update({ t: "submission-state", chatId: "c", state: "accepted" });
    assert.equal(input.value, "", "text clears only on the accepted frame");
    assert.equal(byRole(mounted.root, "attachment-row"), undefined, "chips clear with the text");
    assert.equal(composerEl(mounted.root).dataset.submission, undefined);
    assert.equal(input.readOnly, false);
    assert.equal(input.hasAttribute("aria-readonly"), false);
    assert.equal(sendButton(mounted.root).getAttribute("aria-busy"), null);
    assert.equal(frames(mounted, "chat/draft").filter((m) => m.text === "").length, 1, "one draft reset");
    assert.equal(frames(mounted, "chat/send").length, 1, "acceptance never re-emits the send");
  });

  it("refused keeps the text and restores editability", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true });
    const input = inputOf(mounted.root);
    type(input, "second");
    enter(input);
    mounted.update({ t: "submission-state", chatId: "c", state: "refused" });
    assert.equal(input.value, "second");
    assert.equal(composerEl(mounted.root).dataset.submission, undefined);
    assert.equal(input.readOnly, false);
    assert.equal(frames(mounted, "chat/send").length, 1);
    enter(input);
    assert.equal(frames(mounted, "chat/send").length, 2, "editability is real: the next Enter sends");
  });

  it("unconfirmed keeps the text and lets a newer draft win", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: true });
    const input = inputOf(mounted.root);
    type(input, "second");
    enter(input);
    mounted.update({ t: "submission-state", chatId: "c", state: "unconfirmed" });
    assert.equal(input.value, "second");
    assert.equal(composerEl(mounted.root).dataset.submission, "unconfirmed");
    assert.equal(input.readOnly, false, "a newer local draft is allowed to win");
    type(input, "newer");
    mounted.update({ t: "submission-state", chatId: "c", state: "confirmed" });
    assert.equal(input.value, "newer", "a confirmation never overwrites the newer draft");
  });

  it("a not-ready chat refuses Enter and paste before emit", async () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "running", ready: false });
    const input = inputOf(mounted.root);
    type(input, "held");
    enter(input);
    input.dispatch("paste", {
      clipboardData: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "s.png", arrayBuffer: async () => new Uint8Array([1]) }) }],
      },
    });
    await settle();
    assert.equal(frames(mounted, "chat/send").length, 0);
    assert.equal(frames(mounted, "chat/attach-paste-image").length, 0);
    assert.equal(input.value, "held");
    assert.equal(composerEl(mounted.root).dataset.submission, undefined);
  });
});

describe("shared composer input-less slash commands", () => {
  function mountWithCommand(): Mounted {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({
      t: "session-meta",
      chatId: "c",
      bannerTitle: "demo-agent",
      usage: null,
      availableCommands: [{ name: "run", description: "Run it" }],
    });
    mounted.update({
      t: "chat-attachments",
      chatId: "c",
      supported: true,
      attachments: [{ id: "a1", name: "shot.png", image: true }],
    });
    return mounted;
  }

  it("a refused popup command keeps its text and attached chips in the composer", () => {
    const mounted = mountWithCommand();
    const input = inputOf(mounted.root);
    type(input, "/r");
    assert.ok(byRole(mounted.root, "slash-popup"), "popup opens for the typed command");
    enter(input);
    const sends = frames(mounted, "chat/send");
    assert.equal(sends.length, 1);
    assert.equal(sends[0]!.text, "/run", "the whole command is sent");
    assert.equal(sends[0]!.attachmentIds, undefined, "a text-only command sends no attachments");
    assert.equal(input.value, "/run", "the command stays in the composer while pending");
    assert.equal(composerEl(mounted.root).dataset.submission, "pending");
    mounted.update({ t: "submission-state", chatId: "c", state: "refused" });
    assert.equal(input.value, "/run", "the refused command is kept like a refused prompt");
    assert.equal(composerEl(mounted.root).dataset.submission, undefined);
    assert.ok(byRole(mounted.root, "attachment-row"), "attached chips stay attached");
    assert.equal(frames(mounted, "chat/draft").at(-1)?.text, "/run", "the host draft matches the kept text");
  });

  it("an accepted popup command clears its text and keeps attached chips", () => {
    const mounted = mountWithCommand();
    const input = inputOf(mounted.root);
    type(input, "/r");
    enter(input);
    mounted.update({ t: "submission-state", chatId: "c", state: "accepted" });
    assert.equal(input.value, "", "accepted clears the command text");
    assert.ok(byRole(mounted.root, "attachment-row"), "attached chips stay attached");
  });

  it("Send later keeps its form until the host accepts, and with its time after a refusal", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "idle", ready: true });
    const answer = (state: string): void => mounted.update({ t: "submission-state", chatId: "c", state });
    const submit = (): void => { byRole(mounted.root, "send-later-form")!.dispatch("submit"); };
    type(inputOf(mounted.root), "do it later");
    byRole(mounted.root, "composer-later")!.click();
    byRole(mounted.root, "send-later-amount")!.value = "47";
    submit();
    submit();
    assert.equal(frames(mounted, "chat/send").length, 1, "one send while the answer is out");
    assert.equal(byRole(mounted.root, "send-later-problem")!.textContent, "");

    answer("refused");
    assert.equal(byRole(mounted.root, "send-later-amount")!.value, "47");
    assert.equal(inputOf(mounted.root).value, "do it later");
    submit();
    assert.equal(frames(mounted, "chat/send").length, 2);

    answer("unconfirmed");
    assert.ok(byRole(mounted.root, "send-later-form"), "still open without an answer");
    byRole(mounted.root, "send-later-confirm")!.focus();
    submit();
    answer("accepted");
    assert.equal(byRole(mounted.root, "send-later-form"), undefined);
    assert.equal(inputOf(mounted.root).value, "");
    assert.ok(mounted.document.activeElement === inputOf(mounted.root));
  });

  it("the answer to a plain send leaves an open Send later form alone", () => {
    const mounted = mountChat({ sharedQueue: true });
    mounted.update({ t: "turn", chatId: "c", phase: "idle", ready: true });
    type(inputOf(mounted.root), "now");
    byRole(mounted.root, "composer-later")!.click();
    enter(inputOf(mounted.root));
    mounted.update({ t: "submission-state", chatId: "c", state: "accepted" });
    assert.ok(byRole(mounted.root, "send-later-form"));
  });
});
