// Item 16: page-held chat records fed from forwarded frames — tool locations,
// permission-card locations and child cwds. Pure data in, lookups out.

import assert from "node:assert/strict";
import { createToolCallRecords } from "../src/webapp/toolCallRecords.js";

const toolItem = (id: string, toolCallId: string, edit = false) => ({
  type: "tool",
  id,
  toolCallId,
  kind: edit ? "edit" : "read",
  locations: [{ path: `/ws/${toolCallId}.ts`, line: 4 }],
  diffs: edit ? [{ path: `/ws/${toolCallId}.ts` }] : undefined,
});

describe("tool call records (item 16)", () => {
  it("stores a snapshot's tool items, patches them with ops and resolves locations", () => {
    const records = createToolCallRecords();
    records.noteFrame({
      t: "snapshot", chatId: "c1", rev: 1,
      items: [toolItem("i1", "call_1"), toolItem("i2", "call_2", true)],
    });
    assert.deepEqual(records.toolLocation("c1", undefined, "call_1", 0), { path: "/ws/call_1.ts", line: 4 });
    assert.deepEqual(records.toolLocation("c1", undefined, "call_2", 0), { path: "/ws/call_2.ts", line: 4 });
    assert.equal(records.toolLocation("c1", undefined, "call_1", 1), undefined);
    assert.equal(records.toolLocation("c1", undefined, "call_1", -1), undefined);
    assert.equal(records.toolLocation("c1", undefined, "missing", 0), undefined);
    assert.equal(records.itemsFor("c1", undefined).length, 2);

    records.noteFrame({
      t: "op", chatId: "c1", rev: 2,
      op: { kind: "patch", id: "i1", patch: { ...toolItem("i1", "call_1"), locations: [{ path: "/ws/moved.ts", line: 9 }] } },
    });
    assert.deepEqual(records.toolLocation("c1", undefined, "call_1", 0), { path: "/ws/moved.ts", line: 9 });

    records.noteFrame({ t: "op", chatId: "c1", rev: 3, op: { kind: "append", item: toolItem("i3", "call_3") } });
    assert.deepEqual(records.toolLocation("c1", undefined, "call_3", 0), { path: "/ws/call_3.ts", line: 4 });
    records.noteFrame({ t: "op", chatId: "c1", rev: 4, op: { kind: "remove", id: "i3" } });
    assert.equal(records.toolLocation("c1", undefined, "call_3", 0), undefined);

    records.noteFrame({ t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" });
    assert.equal(records.toolLocation("c1", undefined, "call_1", 0), undefined, "a new presentation clears the old items");
    assert.equal(records.itemsFor("c1", undefined).length, 0);
  });

  it("keeps child scopes separate and a root presentation drops the chat's child scopes", () => {
    const records = createToolCallRecords();
    records.noteFrame({
      t: "view", view: "show-child", chatId: "c1", childId: "k1", cwd: "/ws",
      dirs: { cwd: "/ws/late" },
    });
    assert.equal(records.childCwd("c1", "k1"), "/ws/late");
    records.noteFrame({ t: "child-facts", chatId: "c1", childId: "k1", dirs: { cwd: "/ws/other" } });
    assert.equal(records.childCwd("c1", "k1"), "/ws/other");
    records.noteFrame({
      t: "snapshot", chatId: "c1", childId: "k1", rev: 1,
      items: [toolItem("child-item", "child_call")],
    });
    assert.deepEqual(records.toolLocation("c1", "k1", "child_call", 0), { path: "/ws/child_call.ts", line: 4 });
    assert.equal(records.toolLocation("c1", undefined, "child_call", 0), undefined, "the root scope never sees a child item");
    records.noteFrame({ t: "snapshot", chatId: "c1", rev: 1, items: [toolItem("root-item", "root_call")] });
    // A root presentation resets the root scope and drops the chat's child scopes/cwds.
    records.noteFrame({ t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" });
    assert.equal(records.toolLocation("c1", undefined, "root_call", 0), undefined);
    assert.equal(records.itemsFor("c1", undefined).length, 0);
    assert.equal(records.toolLocation("c1", "k1", "child_call", 0), undefined, "the undisplayed child scope is dropped");
    assert.equal(records.childCwd("c1", "k1"), undefined, "the undisplayed child's cwd is dropped");
    records.noteFrame({
      t: "snapshot", chatId: "c1", childId: "k2", rev: 1,
      items: [toolItem("k2-item", "k2_call")],
    });
    assert.deepEqual(records.toolLocation("c1", "k2", "k2_call", 0), { path: "/ws/k2_call.ts", line: 4 });
    // A child presentation clears its own scope.
    records.noteFrame({ t: "view", view: "show-child", chatId: "c1", childId: "k2", cwd: "/ws", dirs: { cwd: "/ws/k2" } });
    assert.equal(records.toolLocation("c1", "k2", "k2_call", 0), undefined);
  });

  it("switching the presented root chat drops the previous chat's scopes, child cwds and permissions", () => {
    const records = createToolCallRecords();
    records.noteFrame({ t: "view", view: "show-chat", chatId: "a", cwd: "/ws" });
    records.noteFrame({ t: "snapshot", chatId: "a", rev: 1, items: [toolItem("a-root", "a_root")] });
    records.noteFrame({
      t: "view", view: "show-child", chatId: "a", childId: "k1", cwd: "/ws",
      dirs: { cwd: "/ws/a-k1" },
    });
    records.noteFrame({
      t: "snapshot", chatId: "a", childId: "k1", rev: 1,
      items: [{ ...toolItem("a-child", "a_child"), receiptCwd: "/ws/rec" }],
    });
    records.noteFrame({
      t: "interactions", chatId: "a",
      interactions: [{ kind: "permission", interactionId: "p-a", locations: [{ path: "/ws/a.ts", line: 1 }] }],
    });
    records.noteFrame({
      t: "interactions", chatId: "b",
      interactions: [{ kind: "permission", interactionId: "p-b", locations: [{ path: "/ws/b.ts", line: 2 }] }],
    });

    records.noteFrame({ t: "view", view: "show-chat", chatId: "b", cwd: "/ws" });

    assert.deepEqual(records.itemsFor("a", undefined), [], "the previous chat's root scope is dropped");
    assert.equal(records.toolLocation("a", undefined, "a_root", 0), undefined);
    assert.equal(records.toolLocation("a", "k1", "a_child", 0), undefined, "its child scope is dropped");
    assert.equal(records.toolCwd("a", "k1", "a_child"), undefined, "its child receipt cwd is dropped");
    assert.equal(records.childCwd("a", "k1"), undefined, "its child cwd is dropped");
    assert.equal(records.permissionLocation("a", "p-a", 0), undefined, "the previous chat's permissions are dropped");
    assert.deepEqual(records.permissionLocation("b", "p-b", 0), { path: "/ws/b.ts", line: 2 }, "the displayed chat keeps its permissions");
    assert.deepEqual(records.itemsFor("b", undefined), []);
  });

  it("entering one child keeps the displayed chat's root scope and drops other children and chats", () => {
    const records = createToolCallRecords();
    records.noteFrame({ t: "view", view: "show-chat", chatId: "b", cwd: "/ws" });
    records.noteFrame({ t: "snapshot", chatId: "b", rev: 1, items: [toolItem("root", "root_call")] });
    records.noteFrame({
      t: "view", view: "show-child", chatId: "b", childId: "k1", cwd: "/ws",
      dirs: { cwd: "/ws/k1" },
    });
    records.noteFrame({
      t: "snapshot", chatId: "b", childId: "k1", rev: 1,
      items: [toolItem("c1", "call_k1")],
    });
    records.noteFrame({ t: "snapshot", chatId: "c", rev: 1, items: [toolItem("c-root", "c_call")] });
    records.noteFrame({
      t: "interactions", chatId: "c",
      interactions: [{ kind: "permission", interactionId: "p-c", locations: [{ path: "/ws/c.ts", line: 3 }] }],
    });

    records.noteFrame({
      t: "view", view: "show-child", chatId: "b", childId: "k2", cwd: "/ws",
      dirs: { cwd: "/ws/k2" },
    });
    records.noteFrame({
      t: "snapshot", chatId: "b", childId: "k2", rev: 1,
      items: [toolItem("c2", "call_k2")],
    });
    assert.equal(records.toolLocation("b", "k1", "call_k1", 0), undefined, "the previous child scope is dropped");
    assert.equal(records.childCwd("b", "k1"), undefined, "the previous child cwd is dropped");
    assert.deepEqual(records.toolLocation("b", undefined, "root_call", 0), { path: "/ws/root_call.ts", line: 4 }, "the displayed chat's root scope survives");
    assert.deepEqual(records.itemsFor("c", undefined), [], "another chat's scope is dropped");
    assert.equal(records.permissionLocation("c", "p-c", 0), undefined, "another chat's permissions are dropped");
    assert.equal(records.childCwd("b", "k2"), "/ws/k2");

    records.noteFrame({
      t: "view", view: "show-child", chatId: "b", childId: "k1", cwd: "/ws",
      dirs: { cwd: "/ws/k1-new" },
    });
    assert.equal(records.toolLocation("b", "k2", "call_k2", 0), undefined);
    assert.equal(records.childCwd("b", "k2"), undefined);
    assert.equal(records.childCwd("b", "k1"), "/ws/k1-new");
    assert.equal(records.toolLocation("b", "k1", "call_k1", 0), undefined, "the re-entered child scope was reset");
    assert.deepEqual(records.toolLocation("b", undefined, "root_call", 0), { path: "/ws/root_call.ts", line: 4 }, "the root scope still survives child views");
  });

  it("forgetChat drops every scope, child cwd and permission map of the ended chat only", () => {
    const records = createToolCallRecords();
    records.noteFrame({ t: "view", view: "show-chat", chatId: "a", cwd: "/ws" });
    records.noteFrame({ t: "snapshot", chatId: "a", rev: 1, items: [toolItem("a-root", "a_root")] });
    records.noteFrame({ t: "view", view: "show-child", chatId: "a", childId: "k1", cwd: "/ws", dirs: { cwd: "/ws/a" } });
    records.noteFrame({
      t: "snapshot", chatId: "a", childId: "k1", rev: 1,
      items: [{ ...toolItem("a-child", "a_child"), receiptCwd: "/ws/rec" }],
    });
    records.noteFrame({
      t: "interactions", chatId: "a",
      interactions: [{ kind: "permission", interactionId: "p-a", locations: [{ path: "/ws/a.ts", line: 1 }] }],
    });
    records.noteFrame({ t: "snapshot", chatId: "b", rev: 1, items: [toolItem("b-root", "b_root")] });
    records.noteFrame({ t: "child-facts", chatId: "b", childId: "k2", dirs: { cwd: "/ws/b" } });
    records.noteFrame({
      t: "snapshot", chatId: "b", childId: "k2", rev: 1,
      items: [{ ...toolItem("b-child", "b_child"), receiptCwd: "/ws/brec" }],
    });
    records.noteFrame({
      t: "interactions", chatId: "b",
      interactions: [{ kind: "permission", interactionId: "p-b", locations: [{ path: "/ws/b.ts", line: 2 }] }],
    });

    records.forgetChat("b");

    assert.deepEqual(records.itemsFor("b", undefined), []);
    assert.deepEqual(records.itemsFor("b", "k2"), []);
    assert.equal(records.toolLocation("b", undefined, "b_root", 0), undefined);
    assert.equal(records.toolLocation("b", "k2", "b_child", 0), undefined);
    assert.equal(records.toolCwd("b", "k2", "b_child"), undefined);
    assert.equal(records.childCwd("b", "k2"), undefined);
    assert.equal(records.permissionLocation("b", "p-b", 0), undefined);
    assert.deepEqual(records.toolLocation("a", undefined, "a_root", 0), { path: "/ws/a_root.ts", line: 4 }, "another chat is untouched");
    assert.equal(records.childCwd("a", "k1"), "/ws/a");
    assert.deepEqual(records.permissionLocation("a", "p-a", 0), { path: "/ws/a.ts", line: 1 });

    records.forgetChat("unknown");
    records.forgetChat("");
    assert.deepEqual(records.toolLocation("a", undefined, "a_root", 0), { path: "/ws/a_root.ts", line: 4 });
  });

  it("keeps each child tool item's receipt cwd across dir changes, appends and patches", () => {
    const records = createToolCallRecords();
    records.noteFrame({ t: "view", view: "show-child", chatId: "c1", childId: "k1", cwd: "/ws", dirs: { cwd: "/ws/late" } });
    records.noteFrame({
      t: "snapshot", chatId: "c1", childId: "k1", rev: 1,
      items: [
        { ...toolItem("i1", "call_a"), receiptCwd: "/ws/a" },
        { ...toolItem("i2", "call_b"), receiptCwd: "" },
        { ...toolItem("i3", "call_c"), receiptCwd: 42 },
        toolItem("i4", "call_d"),
      ],
    });
    assert.equal(records.toolCwd("c1", "k1", "call_a"), "/ws/a");
    assert.equal(records.toolCwd("c1", "k1", "call_b"), undefined, "empty cwd is absent");
    assert.equal(records.toolCwd("c1", "k1", "call_c"), undefined, "non-string cwd is absent");
    assert.equal(records.toolCwd("c1", "k1", "call_d"), undefined, "missing cwd is absent");
    assert.equal(records.toolCwd("c1", undefined, "call_a"), undefined, "the root scope never reads a child receipt cwd");

    records.noteFrame({ t: "child-facts", chatId: "c1", childId: "k1", dirs: { cwd: "/ws/newer" } });
    assert.equal(records.childCwd("c1", "k1"), "/ws/newer");
    assert.equal(records.toolCwd("c1", "k1", "call_a"), "/ws/a", "a later child cwd never retargets an earlier call");

    records.noteFrame({
      t: "op", chatId: "c1", childId: "k1", rev: 2,
      op: { kind: "append", item: { ...toolItem("i5", "call_e"), receiptCwd: "/ws/e" } },
    });
    assert.equal(records.toolCwd("c1", "k1", "call_e"), "/ws/e");

    records.noteFrame({
      t: "op", chatId: "c1", childId: "k1", rev: 3,
      op: { kind: "patch", id: "i1", patch: { ...toolItem("i1", "call_a"), receiptCwd: "/ws/wrong", locations: [{ path: "/ws/moved.ts", line: 9 }] } },
    });
    assert.equal(records.toolCwd("c1", "k1", "call_a"), "/ws/a", "a patch never overwrites the receipt cwd");
    assert.deepEqual(records.toolLocation("c1", "k1", "call_a", 0), { path: "/ws/moved.ts", line: 9 });

    records.noteFrame({
      t: "op", chatId: "c1", childId: "k1", rev: 4,
      op: { kind: "patch", id: "i1", patch: { receiptCwd: "", status: "done" } },
    });
    assert.equal(records.toolCwd("c1", "k1", "call_a"), "/ws/a", "an invalid patched cwd never erases it");
  });

  it("replaces a tool row on a typed patch while keeping its receipt cwd", () => {
    const records = createToolCallRecords();
    records.noteFrame({
      t: "snapshot", chatId: "c1", childId: "k1", rev: 1,
      items: [{ ...toolItem("i1", "call_a"), receiptCwd: "/ws/a", terminals: [{ terminalId: "t1" }] }],
    });
    records.noteFrame({
      t: "op", chatId: "c1", childId: "k1", rev: 2,
      op: { kind: "patch", id: "i1", patch: { ...toolItem("i1", "call_a"), receiptCwd: "/ws/wrong" } },
    });
    const item = records.itemsFor("c1", "k1")[0]!;
    assert.equal("terminals" in item, false, "a deleted field does not stay across a whole-row patch");
    assert.equal(records.toolCwd("c1", "k1", "call_a"), "/ws/a", "the earlier receipt cwd is kept");
  });

  it("resolves pending and settled permission-card locations from full-state frames", () => {
    const records = createToolCallRecords();
    records.noteFrame({
      t: "interactions", chatId: "c1",
      interactions: [{ kind: "permission", interactionId: "perm-1", locations: [{ path: "/ws/a.ts", line: 2 }] }],
      settled: [{ interactionId: "perm-old", location: "ignored", locations: [{ path: "/ws/old.ts", line: 5 }] }],
    });
    assert.deepEqual(records.permissionLocation("c1", "perm-1", 0), { path: "/ws/a.ts", line: 2 });
    assert.deepEqual(records.permissionLocation("c1", "perm-old", 0), { path: "/ws/old.ts", line: 5 });
    assert.equal(records.permissionLocation("c1", "perm-1", 1), undefined);
    assert.equal(records.permissionLocation("c2", "perm-1", 0), undefined);
    records.noteFrame({ t: "interactions", chatId: "c1", interactions: [], settled: [] });
    assert.equal(records.permissionLocation("c1", "perm-1", 0), undefined, "a new full-state push replaces the old cards");
  });

  it("ignores malformed frames without throwing", () => {
    const records = createToolCallRecords();
    records.noteFrame({ t: "snapshot", chatId: "c1", rev: 1, items: [toolItem("i1", "call_1")] });
    records.noteFrame({ t: "view", view: "show-child", chatId: "c1", childId: "k1", cwd: "/ws", dirs: { cwd: "/ws/k1" } });
    for (const frame of [
      {}, { t: "snapshot" }, { t: "snapshot", chatId: "c1", items: "nope" },
      { t: "op", chatId: "c1", op: null }, { t: "op", chatId: "c1", op: { kind: "patch", id: "x" } },
      { t: "view", view: "show-chat" }, { t: "view", view: "show-chat", chatId: "" },
      { t: "view", view: "show-child", chatId: "c1" }, { t: "view", view: "show-child", chatId: "c1", childId: "" },
      { t: "child-facts", chatId: "c1", dirs: null }, { t: "child-facts", chatId: "c1", childId: 7 },
      { t: "interactions", chatId: "c1", interactions: [null, { kind: "permission" }] },
    ]) {
      records.noteFrame(frame as Record<string, unknown>);
    }
    assert.equal(records.toolLocation("c1", undefined, "call_1", 0)?.path, "/ws/call_1.ts", "malformed views never prune valid state");
    assert.equal(records.childCwd("c1", "k1"), "/ws/k1");
    records.noteFrame({ t: "child-facts", chatId: "c1", childId: "k1", dirs: null });
    assert.equal(records.childCwd("c1", "k1"), undefined);
    assert.equal(records.permissionLocation("c1", "x", 0), undefined);
    assert.equal(records.permissionLocation("c2", "x", 0), undefined);
    assert.deepEqual(records.itemsFor("unknown", undefined), []);
  });
});
