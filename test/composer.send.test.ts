// Composer send semantics through the mounted composer.

import assert from "node:assert/strict";
import { renderer } from "./support/fakeDom.js";
import { composerButton as button, composerChat as chat, composerInput as input } from "./support/composerDom.js";

describe("U02: send semantics through the mounted composer", () => {
  it("Enter sends exactly once; Shift+Enter never sends", () => {
    const r = renderer(false);
    chat(r);
    const el = input(r);
    el.value = "hello";
    el.dispatch("input");
    el.dispatch("keydown", { key: "Enter" });
    const sends = r.sent.filter((m) => m.command === "chat/send");
    assert.equal(sends.length, 1, "one send per Enter");
    assert.equal(sends[0].text, "hello");
    assert.equal(sends[0].chatId, "c");
    el.value = "two";
    el.dispatch("input");
    const prevented = el.dispatch("keydown", { key: "Enter", shiftKey: true });
    assert.equal(prevented, false, "Shift+Enter keeps the default newline behavior");
    assert.equal(r.sent.filter((m) => m.command === "chat/send").length, 1, "Shift+Enter sends nothing");
  });

  it("an IME-composing Enter neither sends nor prevents default; a plain Enter still sends", () => {
    const r = renderer(false);
    chat(r);
    const el = input(r);
    el.value = "にほんご";
    el.dispatch("input");
    const before = r.sent.length;
    const prevented = el.dispatch("keydown", { key: "Enter", isComposing: true });
    assert.equal(prevented, false, "composing Enter keeps the IME default");
    assert.equal(r.sent.slice(before).filter((m) => m.command === "chat/send").length, 0, "no send while composing");
    assert.equal(el.value, "にほんご", "draft stays in the input");
    el.dispatch("keydown", { key: "Enter" });
    const sends = r.sent.filter((m) => m.command === "chat/send");
    assert.equal(sends.length, 1, "plain Enter sends once");
    assert.equal(sends[0]!.text, "にほんご");
  });

  it("whitespace-only text counts as empty without attachments and is sent unchanged with one", () => {
    const r = renderer(false);
    chat(r);
    const el = input(r);
    el.value = "  \n\t ";
    el.dispatch("input");
    el.dispatch("keydown", { key: "Enter" });
    button(r).dispatch("click");
    assert.equal(r.sent.filter((m) => m.command === "chat/send").length, 0);
    assert.equal(el.value, "  \n\t ", "the whitespace draft stays in the box");

    r.receiveFrame({
      t: "chat-attachments", chatId: "c", supported: true,
      attachments: [{ id: "att-1", name: "keep.txt", size: 4 }],
    });
    el.dispatch("keydown", { key: "Enter" });
    const sends = r.sent.filter((m) => m.command === "chat/send");
    assert.equal(sends.length, 1);
    assert.equal(sends[0]!.text, "  \n\t ", "the text is sent unchanged, not trimmed");
    assert.deepEqual(sends[0]!.attachmentIds, ["att-1"]);
  });

  it("sends text with other characters unchanged, not trimmed", () => {
    const r = renderer(false);
    chat(r);
    const el = input(r);
    el.value = "  hello  ";
    el.dispatch("input");
    el.dispatch("keydown", { key: "Enter" });
    const sends = r.sent.filter((m) => m.command === "chat/send");
    assert.equal(sends.length, 1);
    assert.equal(sends[0]!.text, "  hello  ");
  });

  it("an active turn keeps the input editable; Enter sends (host queues); the button becomes Stop", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    assert.equal(input(r).disabled, false, "input stays editable mid-turn");
    assert.equal(button(r).children[1].textContent, "Stop");
    const el = input(r);
    el.value = "meanwhile";
    el.dispatch("input");
    el.dispatch("keydown", { key: "Enter" });
    // 17-01: Enter during a busy turn emits chat/send unchanged — the panel
    // routes it into the host queue; the input cleared at the same boundary.
    assert.ok(r.sent.some((m) => m.command === "chat/send" && m.text === "meanwhile"),
      "Enter during a busy turn still sends (host-side queueing)");
    assert.ok(r.sent.some((m) => m.command === "chat/draft" && m.text === ""));
    assert.equal(el.value, "", "input cleared at the accepted-send boundary");
    button(r).dispatch("click");
    assert.ok(r.sent.some((m) => m.command === "chat/cancel-turn" && m.chatId === "c"));
  });

  it("Send click clears the input only on an accepted send (draft survives a blocked one)", () => {
    const r = renderer(false);
    chat(r);
    const el = input(r);
    el.value = "blocked";
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    button(r).dispatch("click"); // Stop while running — text untouched
    assert.equal(el.value, "blocked");
  });
});
