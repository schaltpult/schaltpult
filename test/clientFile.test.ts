// ATT-01 (09-05 Task 1 — tracer, G-09-2): client-side file upload host
// acceptance — the webview picks the file LOCALLY and ships base64 bytes; the
// host recomputes size, re-sniffs image mime, enforces D9-12 caps, and holds
// the only byte copy. Trust boundary: renderer name/mime/size are untrusted.

import assert from "node:assert/strict";
import { appendClientFile, resolveClientFileKind } from "../src/attachments/clientFile.js";
import {
  MAX_CLIENT_FILE_BYTES,
  MAX_CLIENT_IMAGE_BYTES,
  MAX_CLIENT_FILE_TOTAL_BYTES,
} from "../src/attachments/limits.js";
import {
  MAX_ATTACHMENTS_PER_CHAT,
  heldByteTotal,
  type AttachmentDraft,
} from "../src/attachments/attachmentDraft.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { clearedMessageKeys, lastPostedMessage, loadHostPanel, postedMessages, startChat, waitFor } from "./support/panelHostHarness.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const TXT = Buffer.from("hello client-side file\n", "utf8");
const MP3_MAGIC = Buffer.concat([Buffer.from([0x49, 0x44, 0x33]), Buffer.alloc(64)]);
const WAV_MAGIC = Buffer.concat([Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt "), Buffer.alloc(32)]);
const pngOf = (n: number): Buffer => Buffer.concat([PNG_1X1, Buffer.alloc(Math.max(0, n - PNG_1X1.length))]);

const b64 = (buf: Uint8Array): string => Buffer.from(buf).toString("base64");

const state = (over: Partial<PanelHostState> = {}): PanelHostState => ({
  view: "show-chat",
  chatId: "c1",
  live: true,
  crashed: false,
  openChatIds: ["c1", "c2"],
  pendingCloseChatId: undefined,
  pendingForm: undefined,
  pendingRemoveAgent: undefined,
  authFlow: undefined,
  pendingInteractions: [],
  ...over,
});

describe("clientFile: host acceptance (D9-10/D9-12, T-9-14)", () => {
  it("accepts bytes into a host-held draft, recomputing size from bytes.length", () => {
    const { list, accepted, rejection } = appendClientFile([], {
      bytes: TXT,
      fileName: "notes.txt",
      declaredMime: "text/plain",
    });
    assert.equal(rejection, undefined, `rejection: ${rejection}`);
    assert.equal(list.length, 1);
    assert.deepEqual(accepted?.name, "notes.txt");
    assert.equal(accepted?.size, TXT.byteLength); // declared size never exists to trust
    assert.equal(accepted?.kind, "file");
    assert.ok(accepted?.bytes === TXT, "host holds the decoded buffer");
  });

  it("rejects a file over the 2 MiB per-file cap with the visible reason", () => {
    const big = Buffer.alloc(MAX_CLIENT_FILE_BYTES + 1, 0x61);
    const { list, rejection } = appendClientFile([], { bytes: big, fileName: "big.txt" });
    assert.equal(list.length, 0);
    assert.equal(rejection, "The file is larger than 2 MB and was not added.");
  });

  it("enforces MAX_ATTACHMENTS_PER_CHAT and the 20 MiB raw total budget (D9-12 amended)", () => {
    assert.equal(MAX_CLIENT_FILE_BYTES, 2 * 1024 * 1024);
    assert.equal(MAX_CLIENT_IMAGE_BYTES, 8 * 1024 * 1024);
    assert.equal(MAX_CLIENT_FILE_TOTAL_BYTES, 20 * 1024 * 1024);
    const existing: AttachmentDraft[] = Array.from({ length: MAX_ATTACHMENTS_PER_CHAT }, () =>
      ({ id: "x", name: "f", size: 1, kind: "file", bytes: new Uint8Array(1) }) as never,
    );
    const capped = appendClientFile(existing, { bytes: TXT, fileName: "one.txt" });
    assert.equal(capped.list.length, MAX_ATTACHMENTS_PER_CHAT);
    assert.match(capped.rejection ?? "", /Only 20 attachments per chat/);

    // 20 MiB already HELD as bytes: any further file misses the total even
    // under the per-file cap. No `size` field — the total counts host-held
    // bytes, never a declared size.
    const held: AttachmentDraft[] = [
      { id: "x", name: "f", kind: "file", bytes: new Uint8Array(MAX_CLIENT_FILE_TOTAL_BYTES) } as never,
    ];
    const overTotal = appendClientFile(held, { bytes: Buffer.alloc(1024 * 1024, 0x63), fileName: "b.bin" });
    assert.equal(overTotal.accepted, undefined);
    assert.equal(overTotal.rejection, "Attachments exceed the total budget for this chat — the file was not added.");
    assert.equal(heldByteTotal(held), MAX_CLIENT_FILE_TOTAL_BYTES, "only held bytes are counted");
  });

  it("A-29: a link-only dialog draft's disk size never consumes the accept-time total", () => {
    const linkOnly: AttachmentDraft[] = [
      { id: "att-link", name: "huge.bin", uri: "file:///w/huge.bin", fsPath: "/w/huge.bin", size: MAX_CLIENT_FILE_TOTAL_BYTES },
    ];
    assert.equal(heldByteTotal(linkOnly), 0, "link-only drafts hold no encodable bytes");
    const { list, accepted, rejection } = appendClientFile(linkOnly, { bytes: TXT, fileName: "notes.txt" });
    assert.equal(rejection, undefined, `rejection: ${rejection}`);
    assert.equal(accepted?.name, "notes.txt");
    assert.equal(list.length, 2, "the link-only draft is untouched");
  });

  it("image-kind files cap at 8 MiB: +1 byte rejects with the 8 MB copy, exactly 8 MiB accepts", () => {
    const over = appendClientFile([], { bytes: pngOf(8 * 1024 * 1024 + 1), fileName: "photo.png", declaredMime: "image/png" });
    assert.equal(over.list.length, 0);
    assert.equal(over.rejection, "The file is larger than 8 MB and was not added.");

    const at = appendClientFile([], { bytes: pngOf(8 * 1024 * 1024), fileName: "photo.png", declaredMime: "image/png" });
    assert.equal(at.rejection, undefined, `rejection: ${at.rejection}`);
    assert.equal(at.accepted?.kind, "image");
    assert.equal(at.accepted?.size, 8 * 1024 * 1024);
  });

  it("re-sniffs image mime from magic bytes and discards a mismatched declared mime (T-9-1-01 analog)", () => {
    const { accepted } = appendClientFile([], { bytes: PNG_1X1, fileName: "photo.dat", declaredMime: "image/jpeg" });
    assert.equal(accepted?.kind, "image");
    assert.equal(accepted?.mimeType, "image/png", "sniffed magic bytes decide, never the declared mime");

    const { rejection } = appendClientFile([], { bytes: TXT, fileName: "fake.png", declaredMime: "image/png" });
    assert.match(rejection ?? "", /not a supported image/);
  });

  it("resolveClientFileKind mirrors attachmentKind (extension fallback)", () => {
    assert.equal(resolveClientFileKind("song.mp3"), "audio");
    assert.equal(resolveClientFileKind("song.mp3", "text/plain"), "audio"); // ext fallback wins for non-image/audio mime
    // WR-04: un-sniffable image kinds (svg/bmp/avif/ico) route as plain files
    // on the bytes path — they would dead-end at the magic-byte sniff.
    assert.equal(resolveClientFileKind("x.svg", "image/svg+xml"), "file");
    assert.equal(resolveClientFileKind("y.bmp"), "file");
    assert.equal(resolveClientFileKind("z.avif"), "file");
    assert.equal(resolveClientFileKind("plain.txt", "text/plain"), "file");
    assert.equal(resolveClientFileKind("noext"), "file");
  });

  it("keeps audio declared mime and a file declared mime; name is sanitized to a basename", () => {
    const audio = appendClientFile([], { bytes: MP3_MAGIC, fileName: "clip.mp3", declaredMime: "audio/mpeg" });
    assert.equal(audio.accepted?.kind, "audio");
    assert.equal(audio.accepted?.mimeType, "audio/mpeg");
    const named = appendClientFile([], { bytes: TXT, fileName: "/etc/passwd/../secrets.txt" });
    assert.equal(named.accepted?.name, "secrets.txt");
  });

  it("FIX-20: audio acceptance is authorized by the bytes — WAV declared as audio/mpeg stores audio/wav", () => {
    const { accepted, rejection } = appendClientFile([], {
      bytes: WAV_MAGIC,
      fileName: "clip.mp3",
      declaredMime: "audio/mpeg",
    });
    assert.equal(rejection, undefined, `rejection: ${rejection}`);
    assert.equal(accepted?.kind, "audio");
    assert.equal(accepted?.mimeType, "audio/wav", "the sniffed MIME wins over the declared one");
  });

  it("FIX-20: a .mp3 claim over PNG bytes is rejected at accept and nothing is retained", () => {
    const existing: AttachmentDraft[] = [
      { id: "att-keep", name: "ok.txt", size: TXT.byteLength, kind: "file", bytes: TXT },
    ];
    const { list, accepted, rejection } = appendClientFile(existing, {
      bytes: PNG_1X1,
      fileName: "clip.mp3",
      declaredMime: "audio/mpeg",
    });
    assert.equal(accepted, undefined);
    assert.equal(list.length, 1, "no draft retained");
    assert.equal(list[0]!.id, "att-keep", "the valid remainder of the draft is untouched");
    assert.equal(rejection, "The file contents do not match an audio file.");
  });

  it("FIX-20: an unsupported audio container is rejected with the supported-list copy", () => {
    const theora = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(24), Buffer.from("\x80theora")]);
    const { list, accepted, rejection } = appendClientFile([], {
      bytes: theora,
      fileName: "movie.ogg",
      declaredMime: "audio/ogg",
    });
    assert.equal(accepted, undefined);
    assert.equal(list.length, 0, "nothing retained");
    assert.equal(
      rejection,
      "This file is not a supported audio file (MP3, WAV, OGG, FLAC, M4A, AAC or Opus).",
    );
  });

  // CR-02: chained ID3 headers must return a verdict, not throw past the
  // panel's `void handleIntent` (which would silently drop the attachment).
  it("CR-02: repeated ID3 headers are accepted without an exception", () => {
    const header = Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "latin1");
    const bytes = Buffer.alloc(100 * 1024);
    for (let at = 0; at < bytes.length; at += header.length) header.copy(bytes, at);
    const { accepted, rejection } = appendClientFile([], {
      bytes,
      fileName: "clip.mp3",
      declaredMime: "audio/mpeg",
    });
    assert.equal(rejection, undefined, `rejection: ${rejection}`);
    assert.equal(accepted?.kind, "audio");
    assert.equal(accepted?.mimeType, "audio/mpeg");
  });

  // IN-09: an ID3 size past the payload must not authorize arbitrary bytes.
  it("IN-09: an ID3 tag declaring more bytes than the file is visibly rejected", () => {
    const bytes = Buffer.concat([
      Buffer.from("ID3\x04\x00\x00\x7f\x7f\x7f\x7f", "latin1"),
      TXT,
    ]);
    const { list, accepted, rejection } = appendClientFile([], {
      bytes,
      fileName: "clip.mp3",
      declaredMime: "audio/mpeg",
    });
    assert.equal(accepted, undefined);
    assert.equal(list.length, 0, "nothing retained");
    assert.equal(
      rejection,
      "This file is not a supported audio file (MP3, WAV, OGG, FLAC, M4A, AAC or Opus).",
    );
  });

  it("FIX-20: extensionless WAV bytes declared audio/mpeg are accepted with the sniffed MIME", () => {
    const { accepted, rejection } = appendClientFile([], {
      bytes: WAV_MAGIC,
      fileName: "recording",
      declaredMime: "audio/mpeg",
    });
    assert.equal(rejection, undefined, `rejection: ${rejection}`);
    assert.equal(accepted?.kind, "audio");
    assert.equal(accepted?.mimeType, "audio/wav");
  });
});

describe("chat/attach-client-file intent authorization (T-9-14)", () => {
  const payload = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    command: "chat/attach-client-file",
    chatId: "c1",
    bytesBase64: b64(TXT),
    name: "notes.txt",
    ...over,
  });

  it("accepts a member chat with bounded base64 + name", () => {
    const verdict = validatePanelIntent(payload(), state());
    assert.deepEqual(verdict, {
      accepted: true,
      intent: {
        command: "chat/attach-client-file",
        chatId: "c1",
        bytesBase64: b64(TXT),
        name: "notes.txt",
      },
    });
  });

  it("rejects foreign chatIds, wrong views and malformed payloads", () => {
    assert.equal(validatePanelIntent(payload({ chatId: "zzz" }), state()).accepted, false);
    assert.equal(validatePanelIntent(payload(), state({ view: "welcome" })).accepted, false);
    assert.equal(validatePanelIntent(payload({ name: "" }), state()).accepted, false);
    assert.equal(validatePanelIntent(payload({ name: "x".repeat(257) }), state()).accepted, false);
    assert.equal(validatePanelIntent(payload({ bytesBase64: "!!!" }), state()).accepted, false);
  });

  it("checks base64 length BEFORE decode: 11,200,000-char bound rejects oversized payloads", () => {
    const oversized = "A".repeat(11_200_001);
    const verdict = validatePanelIntent(payload({ bytesBase64: oversized }), state());
    assert.equal(verdict.accepted, false);
    assert.match((verdict as { reason?: string }).reason ?? "", /exceeds the 8 MB cap/);
    // exactly at the bound passes the length gate (shape still valid).
    assert.equal(
      validatePanelIntent(payload({ bytesBase64: "A".repeat(11_200_000) }), state()).accepted,
      true,
    );
  });
});

type AttachDto = {
  chatId: string;
  attachments: { id: string; name: string; size?: number; image?: boolean; error?: string }[];
  notices?: { id: string; text: string }[];
};

function lastAttachments(h: ReturnType<typeof loadHostPanel>, chatId: string): AttachDto {
  const posts = h.posts.filter((p): p is AttachDto => p.t === "chat-attachments" && p.chatId === chatId);
  return posts[posts.length - 1] ?? { chatId, attachments: [] };
}

describe("panel: chat/attach-client-file end-to-end (host acceptance)", () => {
  it("decodes the intent into a host draft chip; the DTO carries id/name/size only — never path, mime or bytes", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach-client-file", chatId, bytesBase64: b64(TXT), name: "notes.txt", mimeType: "text/plain" });
    const dto = lastAttachments(h, chatId);
    assert.equal(dto.attachments.length, 1, "one chip after accept");
    const chip = dto.attachments[0]!;
    assert.deepEqual(
      Object.keys(chip).sort(),
      ["id", "name", "size"],
      `chip fields stay name/size/id — got ${JSON.stringify(chip)}`,
    );
    assert.equal(chip.name, "notes.txt");
    assert.equal(chip.size, TXT.byteLength);
    const wire = JSON.stringify(dto);
    assert.ok(!wire.includes("mime"), "no mime crosses to the webview");
    assert.ok(!wire.includes("bytes"), "no bytes cross to the webview");
    assert.ok(!wire.includes("/w/"), "no path crosses to the webview");
  });

  it("an oversized payload surfaces a visible rejection notice exactly like the paste path", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const big = Buffer.alloc(MAX_CLIENT_FILE_BYTES + 1, 0x61);
    await h.receive({ command: "chat/attach-client-file", chatId, bytesBase64: b64(big), name: "big.txt" });
    const dto = lastAttachments(h, chatId);
    assert.equal(dto.attachments.length, 0, "nothing added");
    assert.ok(lastPostedMessage(h, chatId)?.text.includes("larger than 2 MB and was not added"),
      `visible rejection message — got ${lastPostedMessage(h, chatId)?.text}`);
  });

  it("IN-001: two rejections in one pick batch accumulate as distinct messages; an accepted pick clears the group", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const big = Buffer.alloc(MAX_CLIENT_FILE_BYTES + 1, 0x61);
    await h.receive({ command: "chat/attach-client-file", chatId, bytesBase64: b64(big), name: "a.txt" });
    await h.receive({ command: "chat/attach-client-file", chatId, bytesBase64: b64(big), name: "b.txt" });
    const rejections = postedMessages(h).filter((m) => m.code === "attachment.not-added");
    assert.equal(rejections.length, 2, `both rejections visible — got ${JSON.stringify(rejections)}`);
    assert.equal(new Set(rejections.map((m) => m.key)).size, 2, "distinct keys");

    await h.receive({ command: "chat/attach-client-file", chatId, bytesBase64: b64(TXT), name: "ok.txt" });
    const dto = lastAttachments(h, chatId);
    assert.equal(dto.attachments.length, 1, "accepted pick still lands");
    const cleared = clearedMessageKeys(h);
    for (const message of rejections) assert.ok(cleared.includes(message.key), `cleared ${message.key}`);
  });
});

// 09-05 Task 2: chatAggregate maps client-file drafts to byte blocks gated on
// the OWNING connection's capabilities (D9-13); failures abort atomically.
describe("client-file bytes to the wire (09-05 Task 2)", () => {
  const caps = (over: Record<string, boolean>) => ({
    promptCapabilities: over,
  });

  it("UTF-8 text reaches an embeddedContext agent as an EmbeddedResource TEXT resource (demo-agent <attached-file>)", async () => {
    const h = loadHostPanel(() => ({
      initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: caps({ embeddedContext: true }) },
    }));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach-client-file", chatId, bytesBase64: b64(TXT), name: "notes.txt" });
    const chip = lastAttachments(h, chatId).attachments[0]!;
    await h.receive({ command: "chat/send", chatId, text: "read this", attachmentIds: [chip.id] });
    // The send pipeline has awaited hops — wait for the observable frame
    // instead of a fixed flush count (cf. attachments.test.ts 06.3-12).
    const frame = await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1))!;
    assert.deepEqual(frame.prompt, [
      { type: "text", text: "read this" },
      { type: "resource", resource: { uri: `attachment://${chip.id}/notes.txt`, text: TXT.toString("utf8") } },
    ]);
  });

  it("a sniffed image reaches a promptImage agent as an ImageContent block the model can see", async () => {
    const h = loadHostPanel(() => ({
      initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: caps({ image: true }) },
    }));
    const chatId = await startChat(h);
    await h.receive({
      command: "chat/attach-client-file",
      chatId,
      bytesBase64: b64(PNG_1X1),
      name: "photo.dat",
      mimeType: "image/jpeg", // lying mime — the sniff must win
    });
    const chip = lastAttachments(h, chatId).attachments[0]!;
    await h.receive({ command: "chat/send", chatId, text: "see", attachmentIds: [chip.id] });
    const frame = await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1))!;
    assert.deepEqual(frame.prompt, [
      { type: "text", text: "see" },
      { type: "image", data: b64(PNG_1X1), mimeType: "image/png" },
    ]);
  });

  it("a capability-degraded agent gets ZERO frames: chip error, draft restored (CROSS-06 pattern)", async () => {
    const h = loadHostPanel(() => ({ initialize: DEFAULT_INITIALIZE_RESPONSE })); // no promptCapabilities
    const chatId = await startChat(h);
    const rpcBefore = h.rpcCount();
    await h.receive({ command: "chat/attach-client-file", chatId, bytesBase64: b64(PNG_1X1), name: "photo.png" });
    const chip = lastAttachments(h, chatId).attachments[0]!;
    await h.receive({ command: "chat/send", chatId, text: "see", attachmentIds: [chip.id] });
    // Wait for the settled abort (error posted), then assert no frame ever left.
    const err = await waitFor(() => h.posts.find((p) => p.t === "prompt-error") as { draft?: string } | undefined);
    assert.equal(h.rpcCount(), rpcBefore, "zero initialize/new/prompt frames for the aborted send");
    assert.equal(err.draft, "see", "draft restored verbatim");
    const dto = lastAttachments(h, chatId);
    assert.match(dto.attachments[0]?.error ?? "", /does not support image attachments/);
  });

  it("WR-002: a client-file image chip on a promptImage=false chat shows the per-chip error at attach time, not only after send", async () => {
    const h = loadHostPanel(() => ({
      initialize: { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: caps({ embeddedContext: true }) },
    }));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach-client-file", chatId, bytesBase64: b64(PNG_1X1), name: "photo.png" });
    const dto = lastAttachments(h, chatId) as {
      attachments: { image?: boolean; error?: string }[];
      imageUnsupported?: boolean;
    };
    assert.equal(dto.attachments.length, 1);
    assert.equal(dto.attachments[0]!.image, true, "image-kind chip marker");
    assert.match(dto.attachments[0]!.error ?? "", /does not support images/,
      "client-file image drafts get the same per-chip error as pasted images");
    assert.equal(dto.imageUnsupported, true, "the sr-only note flag is also pushed");
  });
});
