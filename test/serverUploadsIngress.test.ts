// 55-03 (UP-01, AM-14): real-server ingress evidence for pasted images. The
// paste travels through the same strict authority chain and shared byte store
// as a picked file; the host decides acceptance and notice rules, never the
// declared mime. A failed setup disposes the server before rethrowing
// (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { startUploadServer, type UploadClient, type UploadFrame } from "./support/uploadServerHarness.js";

const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
  "0000000d4944415478da63fcffff3f0000050002ff9c0f3f0000000049454e44ae426082",
  "hex",
);
const PNG_B64 = PNG_1X1.toString("base64");
const NOT_IMAGE_B64 = Buffer.from("this is definitely not a supported image").toString("base64");
// 8E: the command families moved into src/server/handlers/, so the "channel never
// does X" guards read the channel and every handler module together.
const CHANNEL_SOURCE = [
  "src/server/channel.ts",
  ...readdirSync(join(process.cwd(), "src/server/handlers"))
    .filter(name => name.endsWith(".ts"))
    .sort()
    .map(name => `src/server/handlers/${name}`),
].map(file => readFileSync(join(process.cwd(), file), "utf8")).join("\n");

const attachmentFrame = (chatId: string) => (frame: UploadFrame): boolean =>
  frame.t === "chat-attachments" && frame.chatId === chatId;

const chipsOf = (frame: UploadFrame): Array<Record<string, unknown>> =>
  (frame.attachments as Array<Record<string, unknown>> | undefined) ?? [];

const messageOf = (frame: UploadFrame): Record<string, unknown> =>
  (frame.message as Record<string, unknown> | undefined) ?? {};

/** A composer ingress rejection raised for one chat (4F: no more notice arrays). */
const rejectionOf = (chatId: string) => (frame: UploadFrame): boolean =>
  frame.t === "message/set"
  && messageOf(frame).code === "attachment.not-added"
  && (messageOf(frame).scope as { chatId?: string } | undefined)?.chatId === chatId;

describe("55-03 uploads ingress tracer (real server, real agent)", () => {
  it("turns a pasted PNG into one host-held image chip through the shared path", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const client = await server.connect();
      clients.push(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;

      const supported = await client.waitFor(
        frame => attachmentFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );
      assert.deepEqual(chipsOf(supported), []);

      const from = client.frames.length;
      client.send({
        command: "chat/attach-paste-image",
        projectId,
        chatId,
        bytesBase64: PNG_B64,
      });
      // 55-07: the host posts the pending chip first; wait for the accepted one.
      const chipFrame = await client.waitFor(
        frame => attachmentFrame(chatId)(frame) && chipsOf(frame).length === 1 && chipsOf(frame)[0]!.pending === undefined,
        "one accepted pasted chip",
        from,
      );
      const chip = chipsOf(chipFrame)[0]!;
      assert.deepEqual(Object.keys(chip).sort(), ["id", "image", "name", "size"], "bounded chip keys only");
      assert.match(String(chip.name), /^pasted-image-\d+\.png$/);
      assert.equal(chip.image, true);
      assert.equal(chip.size, PNG_1X1.byteLength);
      assert.equal(chipFrame.notices, undefined, "the chip frame carries no display notices");

      const runtime = server.runtime.server.projects.get(projectId)! as unknown as {
        bytes(): { draftsOf(owner: { kind: string; tabId: string; chatId: string }): Array<{ id: string }>; size(): number };
      };
      assert.equal(runtime.bytes().size(), 1, "the accepted bytes live in the host store");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("raises a paste rejection and replaces the previous paste message", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const client = await server.connect();
      clients.push(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await client.waitFor(
        frame => attachmentFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );

      const first = client.frames.length;
      client.send({ command: "chat/attach-paste-image", projectId, chatId, bytesBase64: NOT_IMAGE_B64 });
      const firstFrame = await client.waitFor(
        rejectionOf(chatId),
        "first paste rejection",
        first,
      );
      const firstMessage = messageOf(firstFrame);
      assert.equal(
        firstMessage.text,
        "Image not attached: The pasted content is not a supported image (PNG, JPEG, GIF or WebP) and was not added.",
      );
      assert.deepEqual(firstMessage.scope, { kind: "field", chatId, field: "composer" });
      const lastChipFrame = client.frames.filter(attachmentFrame(chatId)).at(-1);
      assert.deepEqual(chipsOf(lastChipFrame ?? {}), [], "a rejected paste creates no chip");

      const second = client.frames.indexOf(firstFrame) + 1;
      client.send({ command: "chat/attach-paste-image", projectId, chatId, bytesBase64: NOT_IMAGE_B64 });
      const secondFrame = await client.waitFor(
        rejectionOf(chatId),
        "second paste rejection",
        second,
      );
      assert.equal(messageOf(secondFrame).key, firstMessage.key, "one paste slot: the next rejection replaces it");
      assert.equal(messageOf(secondFrame).text, firstMessage.text);
      const runtime = server.runtime.server.projects.get(projectId)! as unknown as { bytes(): { size(): number } };
      assert.equal(runtime.bytes().size(), 0, "rejections retain no bytes");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });
});

describe("55-03 uploads ingress rejection matrix (real server)", () => {
  const bigImage = (bytes: number): Buffer => Buffer.concat([PNG_1X1, Buffer.alloc(bytes - PNG_1X1.length)]);
  const BIG_IMAGE_8 = bigImage(8 * 1024 * 1024);
  const BIG_IMAGE_5 = bigImage(5 * 1024 * 1024);

  it("refuses the third image over the combined total while keeping two chips", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const client = await server.connect();
      clients.push(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await client.waitFor(
        frame => attachmentFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );

      for (const image of [BIG_IMAGE_8, BIG_IMAGE_8]) {
        const from = client.frames.length;
        client.send({ command: "chat/attach-paste-image", projectId, chatId, bytesBase64: image.toString("base64") });
        const frame = await client.waitFor(
          f => attachmentFrame(chatId)(f) && chipsOf(f).length > 0,
          "accepted image",
          from,
        );
        assert.equal(frame.notices, undefined, "no display notices on the chip frame");
      }
      const before = chipsOf(client.frames.filter(attachmentFrame(chatId)).at(-1)!).length;
      assert.equal(before, 2);

      const from = client.frames.length;
      client.send({ command: "chat/attach-paste-image", projectId, chatId, bytesBase64: BIG_IMAGE_5.toString("base64") });
      const refused = await client.waitFor(rejectionOf(chatId), "combined-total rejection", from);
      assert.match(String(messageOf(refused).text), /Attachments exceed the 20 MB total budget/);
      const lastChipFrame = client.frames.filter(attachmentFrame(chatId)).at(-1);
      assert.equal(chipsOf(lastChipFrame ?? {}).length, 2, "the accepted chips survive the rejection");
      const runtime = server.runtime.server.projects.get(projectId)! as unknown as { bytes(): { size(): number } };
      assert.equal(runtime.bytes().size(), 2, "no rejected bytes were retained");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("sanitizes hostile picker file names into inert plain chip strings and isolates the other tab", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    const clients: UploadClient[] = [];
    try {
      const client = await server.connect();
      clients.push(client);
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await client.waitFor(
        frame => attachmentFrame(chatId)(frame) && frame.supported === true,
        "attachment support",
        0,
        30_000,
      );
      const other = await server.connect();
      clients.push(other);
      await server.bindFresh(other, server.project);

      const hostile = [
        '<script>alert(1)</script>.png',
        '<svg onload="alert(1)">.png',
        `..\\..\\${"n".repeat(246)}.png`, // exactly 256 characters
      ];
      for (const name of hostile) {
        const from = client.frames.length;
        const previous = chipsOf(client.frames.slice(0, from).filter(attachmentFrame(chatId)).at(-1) ?? {}).length;
        client.send({
          command: "chat/attach-client-file",
          projectId,
          chatId,
          bytesBase64: PNG_B64,
          name,
          mimeType: "image/png",
        });
        const frame = await client.waitFor(
          f => attachmentFrame(chatId)(f) && chipsOf(f).length === previous + 1,
          "hostile-name chip",
          from,
        );
        const chip = chipsOf(frame).at(-1)!;
        assert.equal(typeof chip.name, "string");
        const sanitized = String(chip.name);
        assert.equal(sanitized.includes("/"), false, "no path separator");
        assert.equal(sanitized.includes("\\"), false, "no path separator");
        assert.equal(sanitized.length <= 256, true, "bounded name");
        assert.equal(/[\u0000-\u001f\u007f]/.test(sanitized), false, "no control characters");
      }

      // Control characters in a declared name are removed before the chip
      // reaches the wire — they never appear as chip text.
      const controlFrom = client.frames.length;
      client.send({
        command: "chat/attach-client-file",
        projectId,
        chatId,
        bytesBase64: PNG_B64,
        name: "ctrl\u0001chars.png",
        mimeType: "image/png",
      });
      const controlFrame = await client.waitFor(
        f => attachmentFrame(chatId)(f) && chipsOf(f).length === 4,
        "control-char name chip",
        controlFrom,
      );
      const controlChip = chipsOf(controlFrame)[3]!;
      assert.equal(String(controlChip.name), "ctrlchars.png", "control character removed");

      const attachFrames = other.frames.filter(attachmentFrame(chatId));
      const last = attachFrames.at(-1);
      assert.deepEqual(chipsOf(last ?? {}), [], "the other tab sees no chips");
      assert.equal(
        other.frames.some(frame => frame.t === "message/set" && messageOf(frame).code === "attachment.not-added"),
        false,
        "the other tab sees no ingress messages",
      );
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });
});
