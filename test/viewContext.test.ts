import { strict as assert } from "node:assert";
import { createViewContext } from "../src/application/viewContext.js";

describe("view context", () => {
  it("isolates selection, private input and revision spaces", () => {
    const a = createViewContext();
    const b = createViewContext();
    a.select({ kind: "chat", chatId: "one" });
    b.select({ kind: "chat", chatId: "two" });
    a.setDraft({ kind: "present", text: "private" });
    a.setViewport({ kind: "present", anchorItemId: "item", pinned: false });
    a.setPartialForm({ kind: "present", chatId: "one", interactionId: "i", values: { x: "secret" } });
    a.router.snapshotted("one", 7);
    a.router.snapshottedChild("one", "child", 3);
    assert.equal(b.draft().kind, "absent");
    assert.equal(b.viewport().kind, "absent");
    assert.equal(b.partialForm().kind, "absent");
    assert.equal(b.router.revOf("one"), 0);
    assert.equal(a.router.deliverChild({ chatId: "one", childId: "child", rev: 4 }), true);
    assert.equal(a.router.deliverChild({ chatId: "one", childId: "other", rev: 1 }), true);
    a.dispose();
    assert.equal(b.lease(), "active");
  });
  it("increments draft revisions on every change", () => {
    const context = createViewContext();
    context.setDraft({ kind: "present", text: "" });
    context.setDraft({ kind: "absent" });
    assert.deepEqual(context.draft(), { kind: "absent", revision: 2 });
  });
  it("owns native per-chat display records independently", () => {
    const a = createViewContext();
    const b = createViewContext();
    a.displayStore.setDraft("same", "private");
    a.displayStore.setAnchor("same", { anchorItemId: "one", pinned: true });
    assert.equal(b.displayStore.draftOf("same"), "");
    assert.deepEqual(b.displayStore.anchorOf("same"), { pinned: false });
    a.dispose();
    b.displayStore.setDraft("same", "other");
    assert.equal(b.displayStore.draftOf("same"), "other");
  });
  it("uses the native display records as the selected draft and viewport authority", () => {
    const context = createViewContext();
    context.select({ kind: "chat", chatId: "one" });
    context.displayStore.setDraft("one", "native edit");
    context.displayStore.setAnchor("one", { anchorItemId: "anchor", pinned: true });
    assert.deepEqual(context.draft(), { kind: "present", text: "native edit", revision: 1 });
    assert.deepEqual(context.viewport(), { kind: "present", anchorItemId: "anchor", pinned: true });
    context.setDraft({ kind: "present", text: "context edit" });
    assert.equal(context.displayStore.draftOf("one"), "context edit");
    context.select({ kind: "chat", chatId: "two" });
    assert.equal(context.draft().kind, "absent");
    context.select({ kind: "chat", chatId: "one" });
    assert.equal(context.draft().revision, 2);
  });

  it("isolates typed partial forms by context and complete owner and clears settled owners", () => {
    const a = createViewContext();
    const b = createViewContext();
    const root = { chatId: "chat", interactionId: "request" };
    const child = { ...root, childId: "child" };
    const other = { ...root, childId: "other" };
    const choices = ["a", "b"];
    a.setPartialForm({ kind: "present", ...root, values: { text: "root", count: 0, enabled: false, choices } });
    a.setPartialForm({ kind: "present", ...child, values: { text: "child" } });
    b.setPartialForm({ kind: "present", ...child, values: { text: "private" } });
    choices.push("mutated");
    assert.deepEqual(a.partialForm(root), { kind: "present", ...root, values: { text: "root", count: 0, enabled: false, choices: ["a", "b"] } });
    assert.equal(a.partialForm(other).kind, "absent");
    assert.deepEqual(b.partialForm(child), { kind: "present", ...child, values: { text: "private" } });
    a.retainPartialForms("chat", [child]);
    assert.equal(a.partialForm(root).kind, "absent");
    assert.equal(a.partialForm(child).kind, "present");
    a.retainPartialForms("chat", []);
    assert.equal(a.partialForm(child).kind, "absent");
    assert.equal(b.partialForm(child).kind, "present");
  });

  it("measures retained characters in UTF-16 code units across drafts and partial forms", () => {
    const context = createViewContext();
    assert.equal(context.retainedChars(), 0);
    context.displayStore.setDraft("one", "\u{1F600}");
    context.displayStore.setDraft("two", "three");
    context.select({ kind: "chat", chatId: "one" });
    context.setPartialForm({ kind: "present", chatId: "one", interactionId: "i", values: { note: "hey" } });
    assert.equal(context.retainedChars(), 2 + 5 + JSON.stringify({ note: "hey" }).length);
    context.setPartialForm({ kind: "absent" });
    assert.equal(context.retainedChars(), 7);
    context.displayStore.retire("two");
    assert.equal(context.retainedChars(), 2);
  });
});
