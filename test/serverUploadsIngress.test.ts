// 55-03 (UP-01, AM-14): real-server ingress evidence for pasted images. The
// paste travels through the same strict authority chain and shared byte store
// as a picked file; the host decides acceptance and notice rules, never the
// declared mime. A failed setup disposes the server before rethrowing
// (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import {
  attachmentsFrame,
  attachmentsOf,
  startUploadServer,
  storeOf,
  waitForAttachmentSupport,
  type UploadFrame,
} from "./support/uploadServerHarness.js";
import { PNG_1X1, PNG_1X1_B64 } from "./support/png.js";

const NOT_IMAGE_B64 = Buffer.from("this is definitely not a supported image").toString("base64");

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
    try {
      const client = await server.connect();
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;

      const supported = await waitForAttachmentSupport(client, chatId);
      assert.deepEqual(attachmentsOf(supported), []);

      const from = client.frames.length;
      client.send({
        command: "chat/attach-paste-image",
        projectId,
        chatId,
        bytesBase64: PNG_1X1_B64,
      });
      // 55-07: the host posts the pending chip first; wait for the accepted one.
      const chipFrame = await client.waitFor(
        frame => attachmentsFrame(chatId)(frame) && attachmentsOf(frame).length === 1 && attachmentsOf(frame)[0]!.pending === undefined,
        "one accepted pasted chip",
        from,
      );
      const chip = attachmentsOf(chipFrame)[0]!;
      assert.deepEqual(Object.keys(chip).sort(), ["id", "image", "name", "size"], "bounded chip keys only");
      assert.match(String(chip.name), /^pasted-image-\d+\.png$/);
      assert.equal(chip.image, true);
      assert.equal(chip.size, PNG_1X1.byteLength);
      assert.equal(chipFrame.notices, undefined, "the chip frame carries no display notices");

      assert.equal(storeOf(server, projectId).size(), 1, "the accepted bytes live in the host store");
    } finally {
      await server.dispose();
    }
  });

  it("raises a paste rejection and replaces the previous paste message", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    try {
      const client = await server.connect();
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await waitForAttachmentSupport(client, chatId);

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
      const lastChipFrame = client.frames.filter(attachmentsFrame(chatId)).at(-1);
      assert.deepEqual(attachmentsOf(lastChipFrame ?? {}), [], "a rejected paste creates no chip");

      const second = client.frames.indexOf(firstFrame) + 1;
      client.send({ command: "chat/attach-paste-image", projectId, chatId, bytesBase64: NOT_IMAGE_B64 });
      const secondFrame = await client.waitFor(
        rejectionOf(chatId),
        "second paste rejection",
        second,
      );
      assert.equal(messageOf(secondFrame).key, firstMessage.key, "one paste slot: the next rejection replaces it");
      assert.equal(messageOf(secondFrame).text, firstMessage.text);
      assert.equal(storeOf(server, projectId).size(), 0, "rejections retain no bytes");
    } finally {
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
    try {
      const client = await server.connect();
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await waitForAttachmentSupport(client, chatId);

      for (const [index, image] of [BIG_IMAGE_8, BIG_IMAGE_8].entries()) {
        const from = client.frames.length;
        client.send({ command: "chat/attach-paste-image", projectId, chatId, bytesBase64: image.toString("base64") });
        const frame = await client.waitFor(
          f => attachmentsFrame(chatId)(f)
            && attachmentsOf(f).length === index + 1
            && attachmentsOf(f).every(entry => entry.pending === undefined),
          "accepted image",
          from,
        );
        assert.equal(frame.notices, undefined, "no display notices on the chip frame");
      }
      await client.sync();
      const before = attachmentsOf(client.frames.filter(attachmentsFrame(chatId)).at(-1)!).length;
      assert.equal(before, 2);

      const from = client.frames.length;
      client.send({ command: "chat/attach-paste-image", projectId, chatId, bytesBase64: BIG_IMAGE_5.toString("base64") });
      const refused = await client.waitFor(rejectionOf(chatId), "combined-total rejection", from);
      assert.match(String(messageOf(refused).text), /Attachments exceed the 20 MB total budget/);
      await client.sync();
      const lastChipFrame = client.frames.filter(attachmentsFrame(chatId)).at(-1);
      assert.equal(attachmentsOf(lastChipFrame ?? {}).length, 2, "the accepted chips survive the rejection");
      assert.equal(storeOf(server, projectId).size(), 2, "no rejected bytes were retained");
    } finally {
      await server.dispose();
    }
  });

  it("sanitizes hostile picker file names into inert plain chip strings and isolates the other tab", async function () {
    this.timeout(120_000);
    const server = await startUploadServer();
    try {
      const client = await server.connect();
      const { chatId } = await server.launch(client);
      const projectId = server.project.projectId;
      await waitForAttachmentSupport(client, chatId);
      const other = await server.connect();
      await server.bindFresh(other, server.project);

      const hostile = [
        '<script>alert(1)</script>.png',
        '<svg onload="alert(1)">.png',
        `..\\..\\${"n".repeat(246)}.png`, // exactly 256 characters
      ];
      for (const name of hostile) {
        const from = client.frames.length;
        const previous = attachmentsOf(client.frames.slice(0, from).filter(attachmentsFrame(chatId)).at(-1) ?? {}).length;
        client.send({
          command: "chat/attach-client-file",
          projectId,
          chatId,
          bytesBase64: PNG_1X1_B64,
          name,
          mimeType: "image/png",
        });
        const frame = await client.waitFor(
          f => attachmentsFrame(chatId)(f) && attachmentsOf(f).length === previous + 1,
          "hostile-name chip",
          from,
        );
        const chip = attachmentsOf(frame).at(-1)!;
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
        bytesBase64: PNG_1X1_B64,
        name: "ctrl\u0001chars.png",
        mimeType: "image/png",
      });
      const controlFrame = await client.waitFor(
        f => attachmentsFrame(chatId)(f) && attachmentsOf(f).length === 4,
        "control-char name chip",
        controlFrom,
      );
      const controlChip = attachmentsOf(controlFrame)[3]!;
      assert.equal(String(controlChip.name), "ctrlchars.png", "control character removed");

      const attachFrames = other.frames.filter(attachmentsFrame(chatId));
      const last = attachFrames.at(-1);
      assert.deepEqual(attachmentsOf(last ?? {}), [], "the other tab sees no chips");
      assert.equal(
        other.frames.some(frame => frame.t === "message/set" && messageOf(frame).code === "attachment.not-added"),
        false,
        "the other tab sees no ingress messages",
      );
    } finally {
      await server.dispose();
    }
  });
});
