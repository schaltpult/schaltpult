// ATT-01 (09-01 Task 1 — tracer): the host attachment path end-to-end.
// The end-to-end case drives the REAL compiled panel: picked files →
// per-chat host draft → chat/send with opaque ids → the mock agent's
// session/prompt frames carrying their text.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { attachmentKind, buildBlocks } from "../src/attachments/blockBuilder.js";
import {
  removeAttachment,
  resolveIds,
  sanitizeBasename,
} from "../src/attachments/attachmentDraft.js";
import { attachFiles, loadHostPanel, postedMessages, startChat, flushTwice, takesFiles, waitFor } from "./support/panelHostHarness.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { appendClientFile } from "../src/attachments/clientFile.js";
import { appendPastedImage } from "../src/attachments/pasteImage.js";
import { MAX_CLIENT_FILE_BYTES } from "../src/attachments/limits.js";
import { createTimelineReducer } from "../src/timeline/reducer.js";
import { renderer } from "./support/fakeDom.js";

const textFile = (fileName: string) => ({ fileName, bytes: new TextEncoder().encode(`text of ${fileName}`) });

describe("attachmentDraft helpers (ATT-01)", () => {
  it("sanitizes to a basename and mints opaque host ids", () => {
    assert.equal(sanitizeBasename("/w/notes a.txt"), "notes a.txt");
    assert.equal(sanitizeBasename("C:\\Users\\x\\f.rs"), "f.rs");
    assert.equal(sanitizeBasename("/w/"), "file");
    const { list: added } = appendClientFile([], textFile("a.txt"));
    assert.match(added[0]!.id, /^att-\d+$/);
    assert.equal(added[0]!.name, "a.txt");
  });

  it("removes by id and resolves send-time ids against one list", () => {
    const { list } = appendClientFile(appendClientFile([], textFile("a.txt")).list, textFile("b.txt"));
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

describe("attachment kinds", () => {
  it("attachmentKind derives kind from mime/extension", () => {
    assert.equal(attachmentKind("a.png"), "image");
    assert.equal(attachmentKind("a.jpeg"), "image");
    assert.equal(attachmentKind("a"), "file");
    assert.equal(attachmentKind("a", "audio/wav"), "audio");
    assert.equal(attachmentKind("a", "image/svg+xml"), "image");
    assert.equal(attachmentKind("a", "text/plain"), "file");
  });

});

describe("attach end-to-end against the mock agent (ATT-01 tracer)", () => {
  it("picked files → draft → chat/send → embedded text on the wire", async () => {
    const h = loadHostPanel(takesFiles);
    const chatId = await startChat(h);
    await attachFiles(h, chatId, "notes a.txt", "main.rs");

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
    const frame = await waitFor(() => tools.mock.received.prompt.at(-1));
    assert.ok(frame, "session/prompt reached the mock agent");
    assert.deepEqual(frame.prompt, [
      { type: "text", text: "review these" },
      { type: "resource", resource: { uri: `attachment://${ids[0]}/notes a.txt`, text: "text of notes a.txt" } },
      { type: "resource", resource: { uri: `attachment://${ids[1]}/main.rs`, text: "text of main.rs" } },
    ]);

    // Exactly one prompt frame — no replay.
    assert.equal(tools.mock.received.prompt.length, 1);
  });

  // CR-01 (09 review): the renderer permits attachments-only sends; the host
  // validator must accept text:"" with ids — end-to-end, no state loss.
  // No empty text block goes out: some model APIs refuse one.
  it("a text-empty send with attachment ids reaches the agent as files only", async () => {
    const h = loadHostPanel(takesFiles);
    const chatId = await startChat(h);
    await attachFiles(h, chatId, "a.txt");
    const dto = [...h.posts].reverse().find((p) => p.t === "chat-attachments") as
      { chatId: string; attachments: { id: string }[] } | undefined;
    assert.ok(dto && dto.attachments.length === 1, "one attachment drafted");
    await h.receive({ command: "chat/send", chatId, text: "", attachmentIds: dto.attachments.map((a) => a.id) });
    const frame = await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    assert.ok(frame, "session/prompt reached the mock agent");
    assert.equal(h.posts.filter((p) => p.t === "prompt-error").length, 0, "no silent rejection");
    assert.deepEqual(frame.prompt.map((block) => block.type), ["resource"]);
  });

  // WR-03 (09 review): one forged/unknown id must not strip the whole set —
  // valid ids still send, with a visible notice about the skipped ones.
  it("a send with one forged id keeps the valid attachments and notices the skip", async () => {
    const h = loadHostPanel(takesFiles);
    const chatId = await startChat(h);
    await attachFiles(h, chatId, "a.txt", "b.txt");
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
      { type: "resource", resource: { uri: `attachment://${dto.attachments[0]!.id}/a.txt`, text: "text of a.txt" } },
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
      () => ({ ...takesFiles(), prompt: async () => { throw new RequestError(-32602, "agent refused the prompt"); } }),
    );
    const chatId = await startChat(h);
    await attachFiles(h, chatId, "f.txt");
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
    const h = loadHostPanel(takesFiles);
    const chatId = await startChat(h);
    await attachFiles(h, chatId, "ok.txt");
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

// 09-03 (ATT-01): per-attachment send errors.
describe("attachment send-path gating end-to-end (09-03)", () => {
  const lastAttachmentsDto = (h: ReturnType<typeof loadHostPanel>, chatId: string) =>
    (h.posts.filter((p) => p.t === "chat-attachments") as Record<string, unknown>[])
      .filter((p) => p.chatId === chatId)
      .pop()!;

  it("a file the agent cannot take yields a per-attachment error, no frame, retained draft", async () => {
    const h = loadHostPanel(() => ({}));
    const chatId = await startChat(h);
    await attachFiles(h, chatId, "gone.txt");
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
    assert.match(atts[0]!.error ?? "", /does not support file attachments/);
  });

});

describe("blockBuilder image-branch gating (09.1-01, T-9.1-01/T-9.1-05)", () => {
  const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  it("a lying declared mime never reaches the wire: the sniffed mime wins", async () => {
    const draft = appendPastedImage([], { bytes: JPEG_MAGIC, declaredMime: "image/png" })!.accepted!;
    assert.equal(draft.mimeType, "image/jpeg");
    const built = await buildBlocks({
      text: "x",
      attachments: [{ id: draft.id, name: draft.name, kind: draft.kind, bytes: draft.bytes, mimeType: draft.mimeType }],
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
