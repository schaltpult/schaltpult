// Extracted from ./clientFile.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// ATT-01 (09-05 Task 1 — tracer, G-09-2): client-side file upload host
// acceptance — the webview picks the file LOCALLY and ships base64 bytes; the
// host recomputes size, re-sniffs image mime, enforces D9-12 caps, and holds
// the only byte copy. Trust boundary: renderer name/mime/size are untrusted.

import assert from "node:assert/strict";
import { appendClientFile } from "../src/attachments/clientFile.js";
import { type AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { lastPostedMessage, loadHostPanel, startChat } from "./support/panelHostHarness.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const TXT = Buffer.from("hello client-side file\n", "utf8");
const MP3_MAGIC = Buffer.concat([Buffer.from([0x49, 0x44, 0x33]), Buffer.alloc(64)]);
const WAV_MAGIC = Buffer.concat([Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt "), Buffer.alloc(32)]);
const pngOf = (n: number): Buffer => Buffer.concat([PNG_1X1, Buffer.alloc(Math.max(0, n - PNG_1X1.length))]);

const b64 = (buf: Uint8Array): string => Buffer.from(buf).toString("base64");

describe("clientFile: host acceptance (D9-10/D9-12, T-9-14)", () => {

  it("per-kind image totals: two 8 MiB images hold, a third misses the 20 MiB total", () => {
    let held: AttachmentDraft[] = [];
    for (let i = 0; i < 2; i++) {
      const r = appendClientFile(held, { bytes: pngOf(8 * 1024 * 1024), fileName: `p${i}.png`, declaredMime: "image/png" });
      assert.equal(r.rejection, undefined, `image ${i} accepted`);
      held = r.list;
    }
    const third = appendClientFile(held, { bytes: pngOf(8 * 1024 * 1024), fileName: "p2.png", declaredMime: "image/png" });
    assert.equal(third.accepted, undefined, "16 + 8 MiB > 20 MiB total");
    assert.equal(third.rejection, "Attachments exceed the total budget for this chat — the file was not added.");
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

  it("an oversized image payload surfaces the per-kind 8 MB rejection notice", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const bigImage = pngOf(8 * 1024 * 1024 + 1);
    await h.receive({ command: "chat/attach-client-file", chatId, bytesBase64: b64(bigImage), name: "huge.png", mimeType: "image/png" });
    const dto = lastAttachments(h, chatId);
    assert.equal(dto.attachments.length, 0, "nothing added");
    assert.ok(lastPostedMessage(h, chatId)?.text.includes("larger than 8 MB and was not added"),
      `visible per-kind rejection message — got ${lastPostedMessage(h, chatId)?.text}`);
  });
});
