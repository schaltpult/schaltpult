// ATT-01-PI (09.1-01): pasted-image acceptance, host-side sniffing/caps,
// the image ContentBlock send path, and the composer paste capture — one
// tracer slice paste → chip → wire, per 09.1-CONTEXT (trust boundary:
// renderer bytes are untrusted; the host owns mime, names, caps, base64).

import assert from "node:assert/strict";
import {
  MAX_PASTED_IMAGE_BYTES,
  MAX_ATTACHMENT_TOTAL_BYTES,
  appendPastedImage,
  resetPasteCounterForTests,
} from "../src/attachments/pasteImage.js";
import { sniffImageMime } from "../src/attachments/sniff.js";
import {
  MAX_ATTACHMENTS_PER_CHAT,
  type AttachmentDraft,
} from "../src/attachments/attachmentDraft.js";
import { buildBlocks } from "../src/attachments/blockBuilder.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { lastPostedMessage, loadHostPanel, startChat, flushTwice, waitFor } from "./support/panelHostHarness.js";
import { renderer } from "./support/fakeDom.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const GIF_MAGIC = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00", "latin1");
const WEBP_MAGIC = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "latin1");
const TEXT_BYTES = Buffer.from("just some plain text, not an image", "utf8");
const SVG_SCRIPT = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>`,
  "utf8",
);

const b64 = (buf: Uint8Array): string => Buffer.from(buf).toString("base64");

type AttachDto = {
  chatId: string;
  attachments: { id: string; name: string; size?: number; image?: boolean; error?: string }[];
  notices?: { id: string; text: string }[];
};

function lastAttachments(h: ReturnType<typeof loadHostPanel>, chatId: string): AttachDto {
  const posts = h.posts.filter((p): p is AttachDto => p.t === "chat-attachments" && p.chatId === chatId);
  return posts[posts.length - 1] ?? { chatId, attachments: [] };
}

describe("pasteImage host acceptance (T-9.1-01/T-9.1-02)", () => {
  beforeEach(() => resetPasteCounterForTests());

  it("accepts a PNG into an empty draft: host-minted id, pasted-image name, sniffed mime, bytes held host-side", () => {
    const { list, accepted, rejection } = appendPastedImage([], { bytes: PNG_1X1, declaredMime: "image/png" });
    assert.equal(rejection, undefined);
    assert.ok(accepted);
    assert.equal(list.length, 1);
    assert.match(accepted.id, /^att-\d+$/);
    assert.equal(accepted.name, "pasted-image-1.png");
    assert.equal(accepted.sniffedMime, "image/png");
    assert.equal(accepted.size, PNG_1X1.length);
    assert.ok(accepted.imageBytes instanceof Uint8Array, "bytes live host-side in the draft");
    assert.ok(!("uri" in accepted) && !("fsPath" in accepted), "a pasted bitmap has no URI or fs path");
    assert.equal(list[0]!.id, accepted.id);
  });

  it("a copied named file keeps the sanitized original name instead of pasted-image-N", () => {
    const { list, accepted } = appendPastedImage([], {
      bytes: PNG_1X1,
      declaredMime: "image/png",
      fileName: "Screenshot 2026-10-04 at 12.00.png",
    });
    assert.ok(accepted);
    assert.equal(list[0]!.name, "Screenshot 2026-10-04 at 12.00.png");
  });
});

describe("sniffImageMime magic-byte allowlist (T-9.1-01)", () => {
  it("recognizes png/jpeg/gif/webp magic bytes", () => {
    assert.equal(sniffImageMime(PNG_1X1), "image/png");
    assert.equal(sniffImageMime(JPEG_MAGIC), "image/jpeg");
    assert.equal(sniffImageMime(GIF_MAGIC), "image/gif");
    assert.equal(sniffImageMime(WEBP_MAGIC), "image/webp");
  });

  it("rejects non-image bytes and SVG-with-script payloads with null (never stored)", () => {
    assert.equal(sniffImageMime(TEXT_BYTES), null);
    assert.equal(sniffImageMime(SVG_SCRIPT), null);
    assert.equal(sniffImageMime(new Uint8Array(0)), null);
  });
});

describe("blockBuilder image branch (T-9.1-05)", () => {
  const imageDraft = (bytes: Uint8Array, sniffedMime: string): import("../src/attachments/attachmentDraft.js").ImageAttachmentDraft => {
    const r = appendPastedImage([], { bytes });
    return { ...r.accepted!, sniffedMime };
  };

  it("an image-bytes draft gated on promptImage:true emits an image ContentBlock with host-side base64", async () => {
    const draft = imageDraft(PNG_1X1, "image/png");
    const built = await buildBlocks({
      text: "look",
      attachments: [{ id: draft.id, name: draft.name, imageBytes: draft.imageBytes!, sniffedMime: draft.sniffedMime }],
      capabilities: { embeddedContext: false, promptImage: true },
    });
    assert.equal(built.blocks.length, 2);
    const image = built.blocks[1] as { type: string; data: string; mimeType: string };
    assert.equal(image.type, "image");
    assert.equal(image.mimeType, "image/png");
    assert.deepEqual(Buffer.from(image.data, "base64"), PNG_1X1, "base64 decodes to the exact host-held bytes");
    assert.deepEqual(built.outcomes, [{ status: "sent", attachmentId: draft.id, block: image }]);
  });

  it("promptImage:false yields a per-attachment failed outcome — no link fallback for a bitmap", async () => {
    const draft = imageDraft(PNG_1X1, "image/png");
    const built = await buildBlocks({
      text: "look",
      attachments: [{ id: draft.id, name: draft.name, imageBytes: draft.imageBytes!, sniffedMime: draft.sniffedMime }],
      capabilities: { embeddedContext: true, promptImage: false },
    });
    assert.equal(built.blocks.length, 1, "no image block, no link fallback");
    assert.equal(built.outcomes[0]!.status, "failed");
    assert.ok((built.outcomes[0] as { reason: string }).reason.length > 0, "visible reason");
  });

  it("a lying declared mime never wins: the sniffed mime rides the wire block", () => {
    const r = appendPastedImage([], { bytes: JPEG_MAGIC, declaredMime: "image/png" });
    assert.equal(r.accepted!.sniffedMime, "image/jpeg");
    assert.ok(r.accepted!.name.endsWith(".jpg"), `name derives from the sniffed ext: ${r.accepted!.name}`);
  });
});

describe("paste → chip → send end-to-end against the image-capable mock (ATT-01-PI tracer)", () => {
  beforeEach(() => resetPasteCounterForTests());

  it("paste intent then chat/send emits exactly one session/prompt with text + image blocks; chips clear", async () => {
    const h = loadHostPanel(() => ({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { promptCapabilities: { image: true } },
      },
    }));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach-paste-image", chatId, bytesBase64: b64(PNG_1X1), mime: "image/png" });

    const dto = lastAttachments(h, chatId);
    assert.equal(dto.attachments.length, 1);
    const chip = dto.attachments[0]!;
    assert.equal(chip.name, "pasted-image-1.png");
    assert.equal(chip.image, true, "image-kind marker only");
    assert.equal(chip.size, PNG_1X1.length);
    assert.equal("error" in chip, false);
    assert.ok(!("imageBytes" in chip) && !("data" in chip), "no bytes ever ride the DTO");

    const rpcBefore = h.rpcCount();
    await h.receive({ command: "chat/send", chatId, text: "", attachmentIds: [chip.id] });
    const tools = h.toolsFor(chatId);
    // Sends settle after real-fs round-trips beyond h.receive()'s flush
    // budget — observe the terminal frame, don't assume settlement.
    await waitFor(() => tools.mock.received.prompt.at(-1));
    await flushTwice();
    assert.equal(tools.mock.received.prompt.length, 1, "exactly one session/prompt frame");
    const blocks = tools.mock.received.prompt[0]!.prompt as { type: string; data?: string; mimeType?: string; text?: string }[];
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0]!.type, "text");
    assert.equal(blocks[1]!.type, "image");
    assert.equal(blocks[1]!.mimeType, "image/png");
    assert.deepEqual(Buffer.from(blocks[1]!.data!, "base64"), PNG_1X1);
    assert.ok(h.rpcCount() > rpcBefore);
    assert.deepEqual(lastAttachments(h, chatId).attachments, [], "draft/chips clear on accepted send");
  });

  it("promptImage:false connection aborts the turn with a per-attachment error, zero prompt frames, chips retained", async () => {
    const h = loadHostPanel(() => ({})); // default mock advertises nothing
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach-paste-image", chatId, bytesBase64: b64(PNG_1X1), mime: "image/png" });
    const chip = lastAttachments(h, chatId).attachments[0]!;

    await h.receive({ command: "chat/send", chatId, text: "", attachmentIds: [chip.id] });
    await waitFor(() => h.posts.find((p) => p.t === "prompt-error"));
    await flushTwice();
    const tools = h.toolsFor(chatId);
    assert.equal(tools.mock.received.prompt.length, 0, "zero RPC prompt frames");
    assert.equal(tools.mock.received.sessionNew.length, 0, "the turn aborts before session creation");
    const after = lastAttachments(h, chatId);
    assert.equal(after.attachments.length, 1, "chips retained");
    assert.ok(after.attachments[0]!.error, "per-attachment visible failure");
    const err = h.posts.find((p) => p.t === "prompt-error");
    assert.ok(err, "the aborted turn surfaces as prompt-error");
  });
});

describe("composer paste capture (webview, fakeDom)", () => {
  const flush = async (): Promise<void> => {
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  };

  it("an image item in clipboardData triggers exactly one paste intent and no default text insert", async () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
    const input = r.root.find((e) => e.dataset.role === "composer-input")!;
    const prevented = input.dispatch("paste", {
      clipboardData: {
        items: [
          { kind: "string", type: "text/plain", getAsFile: () => null },
          { kind: "file", type: "image/png", getAsFile: () => ({ name: "image.png", arrayBuffer: async () => PNG_1X1.buffer.slice(PNG_1X1.byteOffset, PNG_1X1.byteOffset + PNG_1X1.byteLength) }) },
        ],
      },
    });
    assert.equal(prevented, true, "default paste behavior suppressed for the image item");
    await flush();
    const intents = r.sent.filter((m) => m.command === "chat/attach-paste-image");
    assert.equal(intents.length, 1);
    const payload = intents[0]!;
    assert.equal(payload.chatId, "c");
    assert.equal(payload.mime, "image/png");
    assert.equal(payload.fileName, undefined, "generic clipboard bitmap name is not treated as a filename");
    assert.deepEqual(Buffer.from(payload.bytesBase64 as string, "base64"), PNG_1X1);
  });

  it("a named copied file rides the intent with its fileName", async () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
    const input = r.root.find((e) => e.dataset.role === "composer-input")!;
    input.dispatch("paste", {
      clipboardData: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "chart.png", arrayBuffer: async () => PNG_1X1 }) }],
      },
    });
    await flush();
    const intents = r.sent.filter((m) => m.command === "chat/attach-paste-image");
    assert.equal(intents.length, 1);
    assert.equal(intents[0]!.fileName, "chart.png");
  });

  it("a text-only paste emits NO paste intent and keeps default textarea behavior", async () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
    const input = r.root.find((e) => e.dataset.role === "composer-input")!;
    const prevented = input.dispatch("paste", {
      clipboardData: { items: [{ kind: "string", type: "text/plain", getAsFile: () => null }] },
    });
    await flush();
    assert.equal(prevented, false, "native text paste untouched");
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-paste-image").length, 0);
  });

  it("WR-04 (C6-1): an oversized paste is rejected with a VISIBLE error-classed aria-live note, cleared by the next accepted paste", async () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
    const input = r.root.find((e) => e.dataset.role === "composer-input")!;
    let read = false;
    input.dispatch("paste", {
      clipboardData: {
        items: [{
          kind: "file",
          type: "image/png",
          getAsFile: () => ({
            name: "huge.png",
            size: 9 * 1024 * 1024,
            arrayBuffer: async () => { read = true; return PNG_1X1; },
          }),
        }],
      },
    });
    await flush();
    assert.equal(read, false, "oversized file is never read/encoded");
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-paste-image").length, 0);
    const note = r.root.find((e) => e.dataset.role === "composer-paste-note");
    assert.ok(note, "paste note region exists");
    assert.equal(note!.textContent, "Image not attached: larger than 8 MB.");
    assert.equal(note!.classList.contains("sr-only"), false, "the note is VISIBLE, never sr-only (UI-SPEC rows 119/137/183)");
    assert.ok(note!.classList.contains("attachment-notice-error"), "error color per UI-SPEC rows 87/103");
    assert.equal(note!.getAttribute("aria-live"), "polite");

    // The next accepted paste clears the rejection note.
    input.dispatch("paste", {
      clipboardData: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "ok.png", size: PNG_1X1.length, arrayBuffer: async () => PNG_1X1 }) }],
      },
    });
    await flush();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-paste-image").length, 1);
    assert.equal(r.root.find((e) => e.dataset.role === "composer-paste-note")!.textContent, "");
  });

  it("WR-05: a crash flip between the paste event and arrayBuffer resolution drops the intent (busy-turn no longer closes it, 17-02 QUEUE-02)", async () => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
    const input = r.root.find((e) => e.dataset.role === "composer-input")!;
    let release!: (buf: ArrayBuffer) => void;
    input.dispatch("paste", {
      clipboardData: {
        items: [{
          kind: "file",
          type: "image/png",
          getAsFile: () => ({ name: "slow.png", size: PNG_1X1.length, arrayBuffer: () => new Promise<ArrayBuffer>((res) => { release = res; }) }),
        }],
      },
    });
    // The chat goes not-ready while arrayBuffer is still pending — the paste
    // channel closes (a plain busy turn no longer closes it).
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: false });
    release(PNG_1X1.buffer.slice(PNG_1X1.byteOffset, PNG_1X1.byteOffset + PNG_1X1.byteLength));
    await flush();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-paste-image").length, 0, "no paste intent through the closed gate");
  });

});

describe("caps enforced BEFORE buffer acceptance (T-9.1-02)", () => {
  it("rejects bytes over the 8 MiB per-image cap with a visible reason and never retains the buffer (D9-12 amended)", () => {
    assert.equal(MAX_PASTED_IMAGE_BYTES, 8 * 1024 * 1024);
    assert.equal(MAX_ATTACHMENT_TOTAL_BYTES, 20 * 1024 * 1024);
    const oversized = Buffer.concat([PNG_1X1, Buffer.alloc(MAX_PASTED_IMAGE_BYTES)]);
    const { list, accepted, rejection } = appendPastedImage([], { bytes: oversized, declaredMime: "image/png" });
    assert.equal(accepted, undefined);
    assert.equal(list.length, 0);
    assert.equal(rejection, "The pasted image is larger than 8 MB and was not added.");
  });

  it("A-29: a link-only dialog draft's disk size does not block a small paste", () => {
    const existing: AttachmentDraft[] = [
      { id: "att-x1", name: "big1.bin", uri: "file:///w/big1.bin", fsPath: "/w/big1.bin", size: MAX_ATTACHMENT_TOTAL_BYTES },
    ];
    const { list, accepted, rejection } = appendPastedImage(existing, { bytes: PNG_1X1 });
    assert.equal(rejection, undefined, `rejection: ${rejection}`);
    assert.ok(accepted?.imageBytes === PNG_1X1, "the paste is accepted");
    assert.equal(list.length, existing.length + 1, "the link-only draft is untouched");
  });

  it("rejects a small paste when host-held bytes reach the 20 MiB shared total budget", () => {
    // No `size` field: only the held imageBytes may consume the total.
    const existing: AttachmentDraft[] = [
      { id: "att-held", name: "held.png", sniffedMime: "image/png", imageBytes: new Uint8Array(MAX_ATTACHMENT_TOTAL_BYTES) },
    ] as never;
    const { list, accepted, rejection } = appendPastedImage(existing, { bytes: PNG_1X1 });
    assert.equal(accepted, undefined);
    assert.equal(list.length, existing.length, "existing draft untouched");
    assert.equal(rejection, "Attachments exceed the 20 MB total budget for this chat — the pasted image was not added.");
  });

  it("the 21st attachment is rejected via the shared 20-per-chat cap", () => {
    const existing: AttachmentDraft[] = Array.from({ length: MAX_ATTACHMENTS_PER_CHAT }, (_, i) => ({
      id: `att-e${i}`, name: `f${i}.txt`, uri: `file:///w/f${i}.txt`, fsPath: `/w/f${i}.txt`,
    }));
    const { list, accepted, rejection } = appendPastedImage(existing, { bytes: PNG_1X1 });
    assert.equal(accepted, undefined);
    assert.equal(list.length, MAX_ATTACHMENTS_PER_CHAT);
    assert.ok(rejection!.includes("20"), `reason names the count cap: ${rejection}`);
  });

  it("unknown magic bytes (text, SVG-with-script) are rejected visibly and never stored", () => {
    for (const bytes of [TEXT_BYTES, SVG_SCRIPT]) {
      const { list, accepted, rejection } = appendPastedImage([], { bytes, declaredMime: "image/png" });
      assert.equal(accepted, undefined, "not accepted");
      assert.equal(list.length, 0, "nothing stored, nothing rendered");
      assert.ok(rejection!.length > 0, "visible rejection reason");
    }
  });

  it("a rejected paste surfaces a host notice in the chat-attachments DTO (never a silent drop)", async () => {
    const h = loadHostPanel(() => ({}));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach-paste-image", chatId, bytesBase64: b64(TEXT_BYTES), mime: "text/plain" });
    const dto = lastAttachments(h, chatId);
    assert.deepEqual(dto.attachments, [], "no chip for rejected bytes");
    assert.ok((lastPostedMessage(h, chatId)?.text.length ?? 0) > 0, "rejection is visible");
    await flushTwice();
  });

  it("a forged paste intent for a foreign chat mutates no draft and retains no bytes", async () => {
    const h = loadHostPanel(() => ({}));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach-paste-image", chatId: "not-a-chat", bytesBase64: b64(PNG_1X1) });
    await flushTwice();
    assert.deepEqual(lastAttachments(h, chatId).attachments, [], "owning chat's draft untouched");
    assert.ok(
      !h.posts.some((p) => p.t === "chat-attachments" && (p as AttachDto).attachments.length > 0),
      "no chat anywhere gained a chip",
    );
  });
});
