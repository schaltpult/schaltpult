// ATT-01 (09-01 Task 1 — tracer): the host attachment path end-to-end.
// linkBlock shape is pinned against the SDK ContentBlock contract; the
// end-to-end case drives the REAL compiled panel: chat/attach → injected
// native picker → per-chat host draft → chat/send with opaque ids → the
// mock agent's session/prompt frames carrying resource_link blocks.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { INLINE_MAX_BYTES, attachmentKind, buildBlocks, embeddedTextBlock, isPathInCwd, linkBlock } from "../src/attachments/blockBuilder.js";
import {
  appendPicked,
  removeAttachment,
  resolveIds,
  sanitizeBasename,
} from "../src/attachments/attachmentDraft.js";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastPostedMessage, loadHostPanel, postedMessages, startChat, activateChat, flushTwice, waitFor } from "./support/panelHostHarness.js";
import { DEFAULT_INITIALIZE_RESPONSE, type MockAgentOverrides } from "./mocks/agent.js";
import { appendPastedImage } from "../src/attachments/pasteImage.js";
import { MAX_CLIENT_FILE_BYTES } from "../src/attachments/limits.js";
import { createTimelineReducer } from "../src/timeline/reducer.js";
import { renderer } from "./support/fakeDom.js";

describe("blockBuilder (ATT-01)", () => {
  it("produces an exact SDK resource_link block with optional fields omitted", () => {
    assert.deepEqual(linkBlock({ uri: "file:///w/a.txt", name: "a.txt" }), {
      type: "resource_link",
      uri: "file:///w/a.txt",
      name: "a.txt",
    });
  });

  it("keeps mimeType/size when present", () => {
    const block = linkBlock({
      uri: "file:///w/a.txt",
      name: "a.txt",
      mimeType: "text/plain",
      size: 12,
    }) as Record<string, unknown>;
    assert.equal(block.mimeType, "text/plain");
    assert.equal(block.size, 12);
  });

});

describe("attachmentDraft helpers (ATT-01)", () => {
  it("sanitizes to a basename and mints opaque host ids", () => {
    assert.equal(sanitizeBasename("/w/notes a.txt"), "notes a.txt");
    assert.equal(sanitizeBasename("C:\\Users\\x\\f.rs"), "f.rs");
    assert.equal(sanitizeBasename("/w/"), "file");
    const { list: added } = appendPicked([], [{ fsPath: "/w/a.txt", uri: "file:///w/a.txt" }]);
    assert.match(added[0]!.id, /^att-\d+$/);
    assert.equal(added[0]!.name, "a.txt");
  });

  it("removes by id and resolves send-time ids against one list", () => {
    const { list } = appendPicked([], [
      { fsPath: "/w/a.txt", uri: "file:///w/a.txt" },
      { fsPath: "/w/b.txt", uri: "file:///w/b.txt" },
    ]);
    const ids = list.map((a) => a.id);
    assert.equal(removeAttachment(list, ids[0]!).length, 1);
    assert.equal(resolveIds(list, ids).resolved.length, 2);
    // WR-03: a forged id is skipped and reported, never dropping the whole set.
    assert.deepEqual(resolveIds(list, [ids[1]!, "att-forged"]), {
      resolved: [list[1]],
      unknown: ["att-forged"],
    });
  });
});

describe("blockBuilder embed path (09-03 — D9-1/D9-2)", () => {
  const caps = (embeddedContext: boolean) => ({ embeddedContext });
  const encoder = new TextEncoder();
  const readOf = (files: Record<string, Uint8Array | Error>) =>
    async (fsPath: string): Promise<Uint8Array> => {
      const v = files[fsPath];
      if (v === undefined) throw new Error("file not found");
      if (v instanceof Error) throw v;
      return v;
    };

  it("embeddedTextBlock produces an exact SDK resource/TextResourceContents block", () => {
    assert.deepEqual(embeddedTextBlock("file:///w/a.txt", "hello"), {
      type: "resource",
      resource: { uri: "file:///w/a.txt", text: "hello" },
    });
    assert.deepEqual(embeddedTextBlock("file:///w/a.txt", "hi", "text/plain"), {
      type: "resource",
      resource: { uri: "file:///w/a.txt", text: "hi", mimeType: "text/plain" },
    });
  });

  it("never embeds when embeddedContext is false (CROSS-06 no-silent-embed)", async () => {
    const r = await buildBlocks({
      text: "hi",
      attachments: [
        { id: "att-1", name: "a.txt", uri: "file:///w/a.txt", fsPath: "/w/a.txt", embed: true, inCwd: true },
      ],
      capabilities: caps(false),
      read: readOf({ "/w/a.txt": encoder.encode("hello") }),
    });
    assert.deepEqual(r.blocks, [
      { type: "text", text: "hi" },
      { type: "resource_link", uri: "file:///w/a.txt", name: "a.txt" },
    ]);
    assert.ok(!r.blocks.some((b) => b.type === "resource"), "no embedded block anywhere");
  });

  it("embeds when advertised and chosen (in-cwd, explicit user choice)", async () => {
    const r = await buildBlocks({
      text: "hi",
      attachments: [
        { id: "att-1", name: "a.txt", uri: "file:///w/a.txt", fsPath: "/w/a.txt", embed: true, inCwd: true },
      ],
      capabilities: caps(true),
      read: readOf({ "/w/a.txt": encoder.encode("hello") }),
    });
    assert.deepEqual(r.blocks, [
      { type: "text", text: "hi" },
      { type: "resource", resource: { uri: "file:///w/a.txt", text: "hello" } },
    ]);
  });

  it("embeds an out-of-cwd file when embeddedContext is available", async () => {
    const r = await buildBlocks({
      text: "hi",
      attachments: [
        { id: "att-1", name: "a.txt", uri: "file:///x/a.txt", fsPath: "/x/a.txt", inCwd: false },
      ],
      capabilities: caps(true),
      read: readOf({ "/x/a.txt": encoder.encode("outside") }),
    });
    assert.deepEqual(r.blocks[1], { type: "resource", resource: { uri: "file:///x/a.txt", text: "outside" } });
    assert.equal(r.notices.length, 0, "no out-of-cwd warning once embedded");
  });

  it("links an out-of-cwd file with a visible warning when embed is unavailable", async () => {
    const r = await buildBlocks({
      text: "hi",
      attachments: [
        { id: "att-1", name: "a.txt", uri: "file:///x/a.txt", fsPath: "/x/a.txt", inCwd: false },
      ],
      capabilities: caps(false),
      read: readOf({ "/x/a.txt": encoder.encode("outside") }),
    });
    assert.deepEqual(r.blocks[1], { type: "resource_link", uri: "file:///x/a.txt", name: "a.txt" });
    assert.equal(r.notices.length, 1);
    assert.equal(r.notices[0]!.kind, "out-of-cwd");
    assert.match(r.notices[0]!.text, /agent may not be able to read this path/i);
  });

  it("refuses oversize files for embed with a typed oversize outcome (link fallback)", async () => {
    const big = { id: "att-1", name: "big.txt", uri: "file:///w/big.txt", fsPath: "/w/big.txt", embed: true, inCwd: true };
    // Known size metadata path (no read needed).
    const byMeta = await buildBlocks({
      text: "hi",
      attachments: [{ ...big, size: INLINE_MAX_BYTES + 1 }],
      capabilities: caps(true),
      read: readOf({}),
    });
    assert.deepEqual(byMeta.blocks[1], {
      type: "resource_link", uri: "file:///w/big.txt", name: "big.txt", size: INLINE_MAX_BYTES + 1,
    });
    assert.equal(byMeta.notices[0]!.kind, "oversize");
    // Read-bytes path agrees.
    const byBytes = await buildBlocks({
      text: "hi",
      attachments: [big],
      capabilities: caps(true),
      read: readOf({ "/w/big.txt": new Uint8Array(INLINE_MAX_BYTES + 1) }),
    });
    assert.equal(byBytes.blocks[1]!.type, "resource_link");
    assert.equal(byBytes.notices[0]!.kind, "oversize");
  });

  it("enforces the 8 MiB total embed budget across files", async () => {
    // Six individually-compliant 1.5 MB files: five embed (7.5 MB), the sixth exceeds the 8 MB total.
    const each = 1536 * 1024;
    const files = [1, 2, 3, 4, 5, 6].map((n) => ({
      id: `att-${n}`, name: `f${n}.txt`, uri: `file:///w/f${n}.txt`, fsPath: `/w/f${n}.txt`, embed: true, inCwd: true,
    }));
    const reads: Record<string, Uint8Array> = {};
    for (const f of files) reads[f.fsPath] = new Uint8Array(each).fill(97);
    const r = await buildBlocks({
      text: "hi",
      attachments: files,
      capabilities: caps(true),
      read: readOf(reads),
    });
    assert.deepEqual(r.blocks.slice(1, 6).map((b) => b.type), ["resource", "resource", "resource", "resource", "resource"]);
    assert.equal(r.blocks[6]!.type, "resource_link", "the budget-exceeding file falls back to a link");
    assert.equal(r.notices[0]!.kind, "total", "WR-04: budget exhaustion gets honest total-budget copy");
    assert.match(r.notices[0]!.text, /budget for this message was already used/);
  });

  it("never embeds non-UTF-8 bytes as mangled text (T-9-08)", async () => {
    const r = await buildBlocks({
      text: "hi",
      attachments: [
        { id: "att-1", name: "blob.bin", uri: "file:///w/blob.bin", fsPath: "/w/blob.bin", embed: true, inCwd: true },
      ],
      capabilities: caps(true),
      read: readOf({ "/w/blob.bin": new Uint8Array([0xff, 0xfe, 0xfd, 0x00, 0x81, 0x82]) }),
    });
    assert.equal(r.blocks[1]!.type, "resource_link");
    assert.equal(r.notices[0]!.kind, "binary");
    const serialized = JSON.stringify(r.blocks);
    assert.ok(!serialized.includes("\uFFFD"), "no U+FFFD replacement chars ever sent");
  });

  it("image/audio kinds always link with a not-inlined notice (D9-1)", async () => {
    const r = await buildBlocks({
      text: "hi",
      attachments: [
        { id: "att-1", name: "pic.png", uri: "file:///w/pic.png", fsPath: "/w/pic.png", mimeType: "image/png", embed: true, inCwd: true },
        { id: "att-2", name: "song.mp3", uri: "file:///w/song.mp3", fsPath: "/w/song.mp3", mimeType: "audio/mpeg", embed: true, inCwd: true },
      ],
      capabilities: caps(true),
      read: readOf({ "/w/pic.png": encoder.encode("x"), "/w/song.mp3": encoder.encode("x") }),
    });
    assert.deepEqual(r.blocks.slice(1).map((b) => b.type), ["resource_link", "resource_link"]);
    assert.deepEqual(r.notices.map((n) => n.kind), ["not-inlined", "not-inlined"]);
    // FIX-20: a dialog-picked audio draft holds no bytes — it stays a link
    // with no claimed MIME, and no inline pathway is added.
    assert.deepEqual(r.blocks[2], { type: "resource_link", uri: "file:///w/song.mp3", name: "song.mp3" });
    assert.ok(!("mimeType" in (r.blocks[2] as object)), "no MIME claim on link-only audio");
  });

  it("a send-time read failure produces a typed failed outcome, not a link", async () => {
    const r = await buildBlocks({
      text: "hi",
      attachments: [
        { id: "att-1", name: "gone.txt", uri: "file:///w/gone.txt", fsPath: "/w/gone.txt", embed: true, inCwd: true },
      ],
      capabilities: caps(true),
      read: readOf({}),
    });
    assert.equal(r.blocks.length, 1, "only the text block — no partial attachment block");
    assert.equal(r.outcomes[0]!.status, "failed");
    assert.match(r.outcomes[0]!.reason, /could not be read/);
    // CR-03 (09 review): raw fs error text (absolute paths) never survives.
    const pathy = new Error("ENOENT: no such file or directory, open '/home/user/secret/gone.txt'");
    (pathy as { code?: string }).code = "ENOENT";
    const r2 = await buildBlocks({
      text: "hi",
      attachments: [
        { id: "att-1", name: "gone.txt", uri: "file:///w/gone.txt", fsPath: "/w/gone.txt", embed: true, inCwd: true },
      ],
      capabilities: caps(true),
      read: async () => { throw pathy; },
    });
    const failed = r2.outcomes[0]!;
    assert.equal(failed.status, "failed");
    const reason = (failed as { reason: string }).reason;
    assert.ok(!reason.includes("/home/user"), "no host path in the reason");
    assert.ok(!reason.includes("open'"), "no fs message text in the reason");
    assert.match(reason, /\[ENOENT\]/, "stable code token at most");
  });

  it("attachmentKind derives kind from mime/extension; isPathInCwd compares resolved paths", () => {
    assert.equal(attachmentKind("a.png"), "image");
    assert.equal(attachmentKind("a.jpeg"), "image");
    assert.equal(attachmentKind("a"), "file");
    assert.equal(attachmentKind("a", "audio/wav"), "audio");
    assert.equal(attachmentKind("a", "image/svg+xml"), "image");
    assert.equal(attachmentKind("a", "text/plain"), "file");
    assert.ok(isPathInCwd("/w/sub/a.txt", "/w"));
    assert.ok(!isPathInCwd("/wx/a.txt", "/w"), "no prefix-sibling false positive");
    assert.ok(isPathInCwd("/w", "/w"));
  });

  it("B13: Windows containment is separator- and case-insensitive without prefix-sibling matches; POSIX stays case-sensitive", () => {
    assert.ok(isPathInCwd("C:\\proj\\a.txt", "C:\\proj"));
    assert.ok(isPathInCwd("c:/PROJ/A.TXT", "C:\\proj"));
    assert.ok(isPathInCwd("C:\\proj", "c:/proj"));
    assert.ok(isPathInCwd("C:\\a.txt", "c:\\"));
    assert.ok(!isPathInCwd("C:\\project2\\a", "C:\\proj"));
    assert.ok(!isPathInCwd("D:\\proj\\a", "C:\\proj"));
    assert.ok(isPathInCwd("\\\\Server\\Share\\a", "\\\\server\\share"));
    assert.ok(!isPathInCwd("\\\\server\\share2\\a", "\\\\server\\share"));
    assert.ok(!isPathInCwd("/w/a", "/W"), "POSIX comparison remains case-sensitive");
    assert.ok(isPathInCwd("/w/sub/a", "/w"));
  });
});

describe("attach end-to-end against the mock agent (ATT-01 tracer)", () => {
  const files = [
    { fsPath: "/w/notes a.txt" },
    { fsPath: "/w/src/main.rs" },
  ];

  it("chat/attach → dialog → draft → chat/send → resource_link blocks on the wire", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      pickAttachments: async () => files,
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });

    // The webview-facing DTO carries sanitized names + opaque ids only.
    const dto = [...h.posts].reverse().find((p) => p.t === "chat-attachments") as
      | { chatId: string; attachments: { id: string; name: string }[] }
      | undefined;
    assert.ok(dto, "chat-attachments DTO posted");
    assert.equal(dto.chatId, chatId);
    assert.deepEqual(
      dto.attachments.map((a) => a.name),
      ["notes a.txt", "main.rs"],
    );
    const ids = dto.attachments.map((a) => a.id);
    for (const a of dto.attachments) {
      const serialized = JSON.stringify(a);
      assert.ok(!serialized.includes("/"), "no path separators in DTO");
      assert.ok(!serialized.includes("file://"), "no URI in DTO");
    }

    await h.receive({
      command: "chat/send",
      chatId,
      text: "review these",
      attachmentIds: ids,
    });

    const tools = h.toolsFor(chatId);
    // Sends with attachments settle after real-fs round-trips (realpath of
    // cwd + each path) that h.receive()'s two flush ticks cannot cover —
    // wait for the terminal observable instead of assuming settlement.
    const frame = await waitFor(() => tools.mock.received.prompt.at(-1));
    assert.ok(frame, "session/prompt reached the mock agent");
    assert.deepEqual(frame.prompt, [
      { type: "text", text: "review these" },
      { type: "resource_link", uri: "file:///w/notes%20a.txt", name: "notes a.txt" },
      { type: "resource_link", uri: "file:///w/src/main.rs", name: "main.rs" },
    ]);

    // Exactly one prompt frame — no replay.
    assert.equal(tools.mock.received.prompt.length, 1);
  });

  it("a cancelled dialog adds nothing", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      pickAttachments: async () => undefined,
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const dtos = h.posts.filter((p) => p.t === "chat-attachments") as
      { attachments: unknown[] }[];
    for (const dto of dtos) assert.equal(dto.attachments.length, 0);
  });

  // CR-01 (09 review): the renderer permits attachments-only sends; the host
  // validator must accept text:"" with ids — end-to-end, no state loss.
  // No empty text block goes out: some model APIs refuse one.
  it("a text-empty send with attachment ids reaches the agent as links only", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      pickAttachments: async () => [{ fsPath: "/w/a.txt" }],
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const dto = [...h.posts].reverse().find((p) => p.t === "chat-attachments") as
      { chatId: string; attachments: { id: string }[] } | undefined;
    assert.ok(dto && dto.attachments.length === 1, "one attachment drafted");
    await h.receive({ command: "chat/send", chatId, text: "", attachmentIds: dto.attachments.map((a) => a.id) });
    const frame = await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    assert.ok(frame, "session/prompt reached the mock agent");
    assert.equal(h.posts.filter((p) => p.t === "prompt-error").length, 0, "no silent rejection");
    assert.deepEqual(frame.prompt.map((block) => block.type), ["resource_link"]);
  });

  // WR-01 (09 review): files beyond the 20-per-chat cap surface a visible
  // notice — never a silent drop.
  it("picking past the per-chat cap truncates with a visible notice", async () => {
    const many = Array.from({ length: 22 }, (_, n) => ({ fsPath: `/w/f${n}.txt` }));
    const h = loadHostPanel(() => ({}), undefined, { pickAttachments: async () => many });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const dto = [...h.posts].reverse().find((p) => p.t === "chat-attachments") as
      { attachments: unknown[]; notices?: { text: string }[] } | undefined;
    assert.ok(dto);
    assert.equal(dto.attachments.length, 20, "cap holds at 20");
    assert.match(lastPostedMessage(h)?.text ?? "", /Only 20 attachments per chat — 2 files were not added/);
  });

  // WR-03 (09 review): one forged/unknown id must not strip the whole set —
  // valid ids still send, with a visible notice about the skipped ones.
  it("a send with one forged id keeps the valid attachments and notices the skip", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      pickAttachments: async () => [{ fsPath: "/w/a.txt" }, { fsPath: "/w/b.txt" }],
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const dto = [...h.posts].reverse().find((p) => p.t === "chat-attachments") as
      { chatId: string; attachments: { id: string }[] } | undefined;
    assert.ok(dto && dto.attachments.length === 2);
    await h.receive({
      command: "chat/send",
      chatId,
      text: "hi",
      attachmentIds: [dto.attachments[0]!.id, "att-forged"],
    });
    const frame = await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    assert.deepEqual(frame.prompt, [
      { type: "text", text: "hi" },
      { type: "resource_link", uri: "file:///w/a.txt", name: "a.txt" },
    ]);
    await flushTwice();
    assert.equal(h.posts.filter((p) => p.t === "prompt-error").length, 0, "not rejected wholesale");
    assert.match(
      postedMessages(h).filter((m) => m.code === "attachment.unknown").at(-1)?.text ?? "",
      /could not be found and was not sent/,
    );
  });
});

describe("prompt echo carries attachment metadata (ATT-01, 06.3-11 extension)", () => {
  const labels = [
    { name: "a.txt", kind: "file" },
    { name: "b.rs", kind: "file" },
  ];

  it("echoUser records attachment labels on the UserItem; dropEcho withdraws them with the text", () => {
    const reducer = createTimelineReducer("c1");
    const op = reducer.echoUser("look", labels);
    assert.equal(op.kind, "append");
    assert.deepEqual((op.item as { attachments?: unknown }).attachments, labels);
    const drop = reducer.dropEcho();
    assert.ok(drop);
    assert.equal(drop.kind, "remove");
    const users = reducer.snapshot().filter((i) => i.type === "user");
    assert.equal(users.length, 0, "failed send withdraws echo + attachments");
  });

  it("settleEcho keeps the row (cancelled turn keeps settled rows)", () => {
    const reducer = createTimelineReducer("c1");
    reducer.echoUser("look", labels);
    reducer.settleEcho();
    const users = reducer.snapshot().filter((i) => i.type === "user");
    assert.equal(users.length, 1);
    assert.deepEqual((users[0] as { attachments?: unknown }).attachments, labels);
  });

  it("timelineView renders an 'Attached:' summary line via textContent only", () => {
    const r = renderer();
    r.receive({
      t: "op", chatId: "c", rev: 2,
      op: { kind: "append", item: { type: "user", id: "u1", text: "look", attachments: labels } },
    });
    const row = r.rows().find((el) => el.dataset.id === "u1")!;
    assert.ok(row, "user row rendered");
    const summary = row.querySelector(".attachments");
    assert.ok(summary, "attachment summary element exists");
    assert.equal(summary!.textContent, "Attached: a.txt, b.rs");
    assert.ok(!summary!.textContent.includes("file://"), "labels only, never paths");
  });

  it("timelineView collapses long lists with +N more; omits the line without attachments", () => {
    const r = renderer();
    r.receive({
      t: "op", chatId: "c", rev: 2,
      op: {
        kind: "append",
        item: {
          type: "user", id: "u2", text: "many",
          attachments: [1, 2, 3, 4, 5].map((n) => ({ name: `f${n}.txt`, kind: "file" })),
        },
      },
    });
    const row = r.rows().find((el) => el.dataset.id === "u2")!;
    assert.equal(row.querySelector(".attachments")!.textContent, "Attached: f1.txt, f2.txt, f3.txt, +2 more");

    const r2 = renderer();
    r2.receive({
      t: "op", chatId: "c", rev: 2,
      op: { kind: "append", item: { type: "user", id: "u3", text: "bare" } },
    });
    const bare = r2.rows().find((el) => el.dataset.id === "u3")!;
    assert.equal(bare.querySelector(".attachments"), undefined, "no summary line without attachments");
  });

  it("end-to-end: failed send withdraws the echo including its attachment summary", async () => {
    const h = loadHostPanel(
      // A definite pre-execution failure (-32602) is the only class that
      // withdraws the echo; an uncertain one keeps it as the record (CR-05).
      () => ({ prompt: async () => { throw new RequestError(-32602, "agent refused the prompt"); } }),
      undefined,
      { pickAttachments: async () => [{ fsPath: "/w/f.txt" }] },
    );
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const ids = (h.posts.filter((p) => p.t === "chat-attachments") as
      { chatId: string; attachments: { id: string }[] }[])
      .filter((p) => p.chatId === chatId)
      .pop()!.attachments.map((a) => a.id);
    await h.receive({ command: "chat/send", chatId, text: "look", attachmentIds: ids });
    await waitFor(() => h.posts.find((p) => p.t === "prompt-error"));
    const entry = h.registry.get(chatId)!;
    const users = entry.chat.snapshot().items.filter((i) => i.type === "user");
    assert.equal(users.length, 0, "no echo row survives a failed send");
  });

  it("end-to-end: accepted send keeps the echo with attachment labels", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      pickAttachments: async () => [{ fsPath: "/w/ok.txt" }],
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const ids = (h.posts.filter((p) => p.t === "chat-attachments") as
      { chatId: string; attachments: { id: string }[] }[])
      .filter((p) => p.chatId === chatId)
      .pop()!.attachments.map((a) => a.id);
    await h.receive({ command: "chat/send", chatId, text: "look", attachmentIds: ids });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    await flushTwice();
    const entry = h.registry.get(chatId)!;
    const users = entry.chat.snapshot().items.filter((i) => i.type === "user");
    assert.equal(users.length, 1);
    assert.deepEqual(
      (users[0] as { attachments?: { name: string; kind: string }[] }).attachments,
      [{ name: "ok.txt", kind: "file" }],
    );
  });

  it("IN-003: an audio client-file draft echoes with kind audio (not the generic file glyph)", async () => {
    const h = loadHostPanel(() => ({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { promptCapabilities: { audio: true } },
      },
    }));
    const chatId = await startChat(h);
    const mp3 = Buffer.concat([Buffer.from([0x49, 0x44, 0x33]), Buffer.alloc(64)]);
    await h.receive({
      command: "chat/attach-client-file",
      chatId,
      bytesBase64: mp3.toString("base64"),
      name: "clip.mp3",
    });
    const ids = (h.posts.filter((p) => p.t === "chat-attachments") as
      { chatId: string; attachments: { id: string }[] }[])
      .filter((p) => p.chatId === chatId)
      .pop()!.attachments.map((a) => a.id);
    await h.receive({ command: "chat/send", chatId, text: "listen", attachmentIds: ids });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    await flushTwice();
    const entry = h.registry.get(chatId)!;
    const users = entry.chat.snapshot().items.filter((i) => i.type === "user");
    assert.deepEqual(
      (users.at(-1) as { attachments?: { name: string; kind: string }[] }).attachments,
      [{ name: "clip.mp3", kind: "audio" }],
    );
  });
});

// 09-03 (ATT-01): panel-level capability/failure contract — embed on the
// wire, visible fallbacks in the DTO, per-attachment send errors.
describe("attachment send-path gating end-to-end (09-03)", () => {
  const withEmbeddedContext = (): MockAgentOverrides => ({
    initialize: {
      ...DEFAULT_INITIALIZE_RESPONSE,
      agentCapabilities: { promptCapabilities: { embeddedContext: true } },
    },
  });
  const lastAttachmentsDto = (h: ReturnType<typeof loadHostPanel>, chatId: string) =>
    (h.posts.filter((p) => p.t === "chat-attachments") as Record<string, unknown>[])
      .filter((p) => p.chatId === chatId)
      .pop()!;

  it("an out-of-cwd real file embeds when the agent advertises embeddedContext", async () => {
    const tmp = await fs.mkdtemp(join(tmpdir(), "att9-"));
    const file = join(tmp, "notes.txt");
    await fs.writeFile(file, "embedded notes", "utf8");
    const h = loadHostPanel(withEmbeddedContext, undefined, {
      pickAttachments: async () => [{ fsPath: file }],
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const ids = (lastAttachmentsDto(h, chatId).attachments as { id: string }[]).map((a) => a.id);
    await h.receive({ command: "chat/send", chatId, text: "read this", attachmentIds: ids });
    // 06.3-12 title wiring added awaited hops to the send pipeline — wait for
    // the observable frame instead of a fixed flush count.
    const frame = await waitFor(
      () => h.toolsFor(chatId).mock.received.prompt.at(-1),
    )!;
    assert.equal(frame.prompt[1]!.type, "resource");
    assert.equal((frame.prompt[1] as { resource: { text: string } }).resource.text, "embedded notes");
    assert.ok(!JSON.stringify(frame).includes("\uFFFD"));
  });

  it("a deleted file yields a per-attachment error, no frame, retained draft", async () => {
    const h = loadHostPanel(withEmbeddedContext, undefined, {
      pickAttachments: async () => [{ fsPath: "/nonexistent-att-dir/gone.txt" }],
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const ids = (lastAttachmentsDto(h, chatId).attachments as { id: string }[]).map((a) => a.id);
    await h.receive({ command: "chat/send", chatId, text: "look", attachmentIds: ids });
    await waitFor(() => [...h.posts].reverse().find((p) => p.t === "prompt-error"));
    await flushTwice();
    assert.equal(h.toolsFor(chatId).mock.received.prompt.length, 0, "no prompt frame");
    const errPost = [...h.posts].reverse().find((p) => p.t === "prompt-error") as { draft: string } | undefined;
    assert.ok(errPost, "prompt-error posted");
    assert.equal(errPost!.draft, "look", "draft text restored");
    const dto = lastAttachmentsDto(h, chatId);
    const atts = dto.attachments as { id: string; name: string; error?: string }[];
    assert.equal(atts.length, 1, "failed attachment retained in the draft");
    assert.match(atts[0]!.error ?? "", /could not be read/);
  });

  // Regression (2026-10-25 suite flake): h.receive() dispatches intents
  // fire-and-forget (the real webview API returns void) and its two flush
  // ticks cannot cover the send pipeline's real-fs round-trips — under
  // libuv pool latency the observables settle after the asserts ran. A
  // deliberately slow resolveAttachmentPath pins the event-based waits.
  it("a slow attachment pipeline still posts prompt-error and restores the draft", async () => {
    const h = loadHostPanel(withEmbeddedContext, undefined, {
      pickAttachments: async () => [{ fsPath: "/nonexistent-att-dir/gone.txt" }],
      aggregateDeps: () => ({
        resolveAttachmentPath: async (p: string) => {
          await new Promise((r) => setTimeout(r, 25));
          return p;
        },
      }),
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const ids = (lastAttachmentsDto(h, chatId).attachments as { id: string }[]).map((a) => a.id);
    await h.receive({ command: "chat/send", chatId, text: "look", attachmentIds: ids });
    const errPost = await waitFor(
      () => [...h.posts].reverse().find((p) => p.t === "prompt-error") as { draft: string } | undefined,
    );
    assert.equal(errPost.draft, "look", "draft text restored");
    assert.equal(h.toolsFor(chatId).mock.received.prompt.length, 0, "no prompt frame");
  });

  it("image and out-of-cwd links surface visible notices in the DTO", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      pickAttachments: async () => [{ fsPath: "/w/pic.png" }, { fsPath: "/outside/o.txt" }],
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const ids = (lastAttachmentsDto(h, chatId).attachments as { id: string }[]).map((a) => a.id);
    await h.receive({ command: "chat/send", chatId, text: "look", attachmentIds: ids });
    const frame = await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    assert.deepEqual(frame.prompt.slice(1).map((b) => b.type), ["resource_link", "resource_link"]);
    await flushTwice();
    const dto = lastAttachmentsDto(h, chatId);
    const notices = (dto.notices as { name: string; text: string }[]) ?? [];
    assert.equal(notices.length, 2);
    assert.match(notices.find((n) => n.name === "pic.png")!.text, /link/i);
    assert.match(notices.find((n) => n.name === "o.txt")!.text, /agent may not be able to read this path/);
    for (const n of notices) {
      assert.ok(!n.text.includes("file://"), "notices never carry paths");
    }
  });

  it("unknown-id skip notice and sent fallback notices are both visible (WR-05)", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      pickAttachments: async () => [{ fsPath: "/outside/o.txt" }],
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const ids = (lastAttachmentsDto(h, chatId).attachments as { id: string }[]).map((a) => a.id);
    await h.receive({ command: "chat/send", chatId, text: "look", attachmentIds: [...ids, "bogus-id"] });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    await flushTwice();
    assert.match(
      postedMessages(h).filter((m) => m.code === "attachment.unknown").at(-1)?.text ?? "",
      /could not be found and was not sent/,
    );
    const dto = lastAttachmentsDto(h, chatId);
    const notices = (dto.notices as { id: string; text: string }[]) ?? [];
    assert.ok(notices.length > 0, "the sent fallback notices are still in the chip strip");
  });

  it("dialog cancel preserves the host's last notices (WR-06, no desync)", async () => {
    let next: { fsPath: string }[] | undefined = [{ fsPath: "/outside/o.txt" }];
    const h = loadHostPanel(() => ({}), undefined, {
      pickAttachments: async () => next,
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const ids = (lastAttachmentsDto(h, chatId).attachments as { id: string }[]).map((a) => a.id);
    await h.receive({ command: "chat/send", chatId, text: "look", attachmentIds: ids });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    await flushTwice();
    assert.ok((lastAttachmentsDto(h, chatId).notices as unknown[] | undefined)?.length, "send stored a notice");

    next = undefined; // user cancels the attach dialog
    await h.receive({ command: "chat/attach", chatId });

    // A later re-present (chat switch away and back) must still carry the
    // notices — the host map was the webview's mirror all along.
    const other = await startChat(h);
    await activateChat(h, chatId);
    const dto = lastAttachmentsDto(h, chatId);
    const notices = (dto.notices as { text: string }[]) ?? [];
    assert.equal(notices.length, 1, "cancel kept exactly the last send's notices");
    assert.match(notices[0]!.text, /agent may not be able to read this path/);
    void other;
  });
});

describe("blockBuilder image-branch gating (09.1-01, T-9.1-01/T-9.1-05)", () => {
  const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  it("promptImage=false fails the image attachment with a visible reason and no fallback block", async () => {
    const draft = appendPastedImage([], { bytes: JPEG_MAGIC })!.accepted!;
    const built = await buildBlocks({
      text: "x",
      attachments: [{ id: draft.id, name: draft.name, imageBytes: draft.imageBytes, sniffedMime: draft.sniffedMime }],
      capabilities: { embeddedContext: true, promptImage: false },
    });
    assert.equal(built.blocks.length, 1, "text block only");
    assert.equal(built.outcomes[0]!.status, "failed");
    assert.ok((built.outcomes[0] as { reason: string }).reason.length > 0);
  });

  it("a lying declared mime never reaches the wire: the sniffed mime wins", async () => {
    const draft = appendPastedImage([], { bytes: JPEG_MAGIC, declaredMime: "image/png" })!.accepted!;
    assert.equal(draft.sniffedMime, "image/jpeg");
    const built = await buildBlocks({
      text: "x",
      attachments: [{ id: draft.id, name: draft.name, imageBytes: draft.imageBytes, sniffedMime: draft.sniffedMime }],
      capabilities: { embeddedContext: false, promptImage: true },
    });
    assert.equal((built.blocks[1] as { mimeType: string }).mimeType, "image/jpeg");
  });
});

// 09-05 Task 2 (D9-13/D9-14): client-file bytes → ACP base64 blocks, gated on
// the OWNING connection's capabilities. NEVER BlobResourceContents (demo-agent
// silently drops blob resources — verified interop 2026-10-06).
describe("blockBuilder client-file bytes branch (09-05)", () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const TXT = Buffer.from("hello embedded file\n", "utf8");
  const WAV = Buffer.concat([Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt "), Buffer.alloc(32)]);
  const caps = (over: Partial<{ embeddedContext: boolean; promptImage: boolean; promptAudio: boolean }> = {}) => ({
    embeddedContext: false,
    promptImage: false,
    promptAudio: false,
    ...over,
  });

  it("image bytes + promptImage → exact SDK ImageContent (shared with the 9.1 pasted branch)", async () => {
    const built = await buildBlocks({
      text: "x",
      attachments: [{ id: "att-1", name: "p.png", kind: "image", bytes: PNG, mimeType: "image/png" }],
      capabilities: caps({ promptImage: true }),
    });
    assert.deepEqual(built.blocks, [
      { type: "text", text: "x" },
      { type: "image", data: Buffer.from(PNG).toString("base64"), mimeType: "image/png" },
    ]);
    assert.equal(built.outcomes[0]!.status, "sent");
  });

  it("audio bytes + promptAudio → exact SDK AudioContent", async () => {
    const built = await buildBlocks({
      text: "x",
      attachments: [{ id: "att-1", name: "c.wav", kind: "audio", bytes: WAV, mimeType: "audio/wav" }],
      capabilities: caps({ promptAudio: true }),
    });
    assert.deepEqual(built.blocks[1], {
      type: "audio",
      data: Buffer.from(WAV).toString("base64"),
      mimeType: "audio/wav",
    });
  });

  it("FIX-20: the wire MIME is re-sniffed — a declared audio/mpeg never reaches an audio block", async () => {
    const built = await buildBlocks({
      text: "x",
      attachments: [{ id: "att-1", name: "c.mp3", kind: "audio", bytes: WAV, mimeType: "audio/mpeg" }],
      capabilities: caps({ promptAudio: true }),
    });
    assert.deepEqual(built.blocks[1], {
      type: "audio",
      data: Buffer.from(WAV).toString("base64"),
      mimeType: "audio/wav",
    });
    assert.ok(!JSON.stringify(built.blocks).includes("audio/mpeg"), "declared MIME never crosses");
  });

  it("FIX-20: bytes without an audio signature fail the chip at the wire and send no audio block", async () => {
    const built = await buildBlocks({
      text: "x",
      attachments: [{ id: "att-1", name: "clip.mp3", kind: "audio", bytes: PNG, mimeType: "audio/mpeg" }],
      capabilities: caps({ promptAudio: true }),
    });
    assert.deepEqual(built.blocks, [{ type: "text", text: "x" }], "no audio block for unverified bytes");
    assert.deepEqual(built.outcomes, [
      { status: "failed", attachmentId: "att-1", reason: "the file contents do not match an audio file" },
    ]);
  });

  it("UTF-8 text + embeddedContext → EmbeddedResource TextResourceContents with the D9-11 attachment:// uri — never a blob", async () => {
    const built = await buildBlocks({
      text: "x",
      attachments: [{ id: "att-7", name: "notes.txt", kind: "file", bytes: TXT, mimeType: "text/plain" }],
      capabilities: caps({ embeddedContext: true }),
    });
    assert.deepEqual(built.blocks[1], {
      type: "resource",
      resource: {
        uri: "attachment://att-7/notes.txt",
        text: "hello embedded file\n",
        mimeType: "text/plain",
      },
    });
    const resource = (built.blocks[1] as { resource: Record<string, unknown> }).resource;
    assert.ok(!("blob" in resource), "D9-14: never BlobResourceContents");
  });

  it("non-UTF-8 binary fails visibly even when embeddedContext=true (D9-14 honest rejection)", async () => {
    const binary = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x00, 0x33, 0x44, 0x55, 0x66, 0x77]);
    const built = await buildBlocks({
      text: "x",
      attachments: [{ id: "att-1", name: "thing.bin", kind: "file", bytes: binary }],
      capabilities: caps({ embeddedContext: true }),
    });
    assert.equal(built.blocks.length, 1, "no block emitted");
    assert.equal(built.outcomes[0]!.status, "failed");
    assert.equal(
      (built.outcomes[0] as { reason: string }).reason,
      "this agent cannot receive binary files without a shared filesystem",
    );
  });

  it("capability off fails per kind with the visible reason and no link fallback", async () => {
    for (const [kind, bytes, cap, reason] of [
      ["image", PNG, "promptImage", "this agent does not support image attachments"],
      ["audio", WAV, "promptAudio", "this agent does not support audio attachments"],
      ["file", TXT, "embeddedContext", "this agent does not support file attachments"],
    ] as const) {
      const built = await buildBlocks({
        text: "x",
        attachments: [{ id: "att-1", name: `f.${kind === "file" ? "txt" : kind}`, kind, bytes }],
        capabilities: caps({}),
      });
      assert.equal(built.blocks.length, 1, `${kind}: text block only — no link fallback for byte attachments`);
      assert.equal((built.outcomes[0] as { status: string; reason: string }).status, "failed");
      assert.equal((built.outcomes[0] as { reason: string }).reason, reason);
    }
  });

  it("send-time second gate: per-kind >2/>8 MiB per-file and >20 MiB message totals fail with size reasons", async () => {
    const big = Buffer.alloc(MAX_CLIENT_FILE_BYTES + 1, 0x61);
    const perFile = await buildBlocks({
      text: "x",
      attachments: [{ id: "att-1", name: "big.txt", kind: "file", bytes: big }],
      capabilities: caps({ embeddedContext: true }),
    });
    assert.equal((perFile.outcomes[0] as { reason: string }).reason, "this file is larger than 2 MB");
    assert.equal(perFile.blocks.length, 1);

    // Image-kind files cap at 8 MiB (D9-12 amended): +1 byte fails per-kind.
    const bigImage = Buffer.concat([PNG, Buffer.alloc(8 * 1024 * 1024 + 1 - PNG.length)]);
    const perFileImage = await buildBlocks({
      text: "x",
      attachments: [{ id: "att-i", name: "huge.png", kind: "image", bytes: bigImage }],
      capabilities: caps({ promptImage: true }),
    });
    assert.equal((perFileImage.outcomes[0] as { reason: string }).reason, "this file is larger than 8 MB");
    assert.equal(perFileImage.blocks.length, 1);

    // Two 8 MiB images hold; 2+2+1 MiB of raw files (each under the 2 MiB
    // per-file cap) pushes past the 20 MiB total — only the last fails.
    const eight = Buffer.concat([PNG, Buffer.alloc(8 * 1024 * 1024 - PNG.length)]);
    const two = Buffer.alloc(2 * 1024 * 1024, 0x61);
    const over = await buildBlocks({
      text: "x",
      attachments: [
        { id: "att-1", name: "i1.png", kind: "image" as const, bytes: eight },
        { id: "att-2", name: "i2.png", kind: "image" as const, bytes: eight },
        { id: "att-3", name: "r1.bin", kind: "file" as const, bytes: two },
        { id: "att-4", name: "r2.bin", kind: "file" as const, bytes: two },
        { id: "att-5", name: "one.bin", kind: "file" as const, bytes: Buffer.alloc(1) },
      ],
      capabilities: caps({ promptImage: true, embeddedContext: true }),
    });
    const failed = over.outcomes.filter((o) => o.status === "failed") as { reason: string }[];
    assert.equal(failed.length, 1, "exactly one total-budget failure");
    assert.equal(failed[0]!.reason, "attachments exceed the total budget for this message");
    assert.equal(over.blocks.length, 5, "text + two images + two files sent");

    // Exactly 20 MiB raw passes (8+8+2+2, each file under its per-kind cap); 20 MiB + 1 byte fails.
    const atTotal = await buildBlocks({
      text: "x",
      attachments: [
        { id: "att-1", name: "i1.png", kind: "image" as const, bytes: eight },
        { id: "att-2", name: "i2.png", kind: "image" as const, bytes: eight },
        { id: "att-3", name: "r1.bin", kind: "file" as const, bytes: two },
        { id: "att-4", name: "r2.bin", kind: "file" as const, bytes: two },
      ],
      capabilities: caps({ promptImage: true, embeddedContext: true }),
    });
    assert.equal(atTotal.outcomes.filter((o) => o.status === "failed").length, 0, "exactly 20 MiB passes");
    assert.equal(atTotal.blocks.length, 5);
    const overByOne = await buildBlocks({
      text: "x",
      attachments: [
        { id: "att-1", name: "i1.png", kind: "image" as const, bytes: eight },
        { id: "att-2", name: "i2.png", kind: "image" as const, bytes: eight },
        { id: "att-3", name: "r1.bin", kind: "file" as const, bytes: two },
        { id: "att-4", name: "r2.bin", kind: "file" as const, bytes: two },
        { id: "att-5", name: "one.bin", kind: "file" as const, bytes: Buffer.alloc(1) },
      ],
      capabilities: caps({ promptImage: true, embeddedContext: true }),
    });
    assert.equal((overByOne.outcomes.filter((o) => o.status === "failed")[0] as { reason: string }).reason,
      "attachments exceed the total budget for this message");
  });
});
