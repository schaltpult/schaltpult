// Phase 29 adversarial gap validation (FIX-19/FIX-20). These tests deliberately
// exercise the layers the shipped suites only reached indirectly:
//   1. the real-size 20 MiB images + 8 MiB embedded-text prompt through the
//      actual send path (not just promptFrameBytes arithmetic);
//   2. every advertised audio family through ACCEPT (not only the sniffer);
//   3. the visible audio rejection through the real host panel.

import assert from "node:assert/strict";
import {
  client,
  methods,
  type ClientConnection,
} from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatHooks } from "../src/chat/chatTypes.js";
import { appendClientFile } from "../src/attachments/clientFile.js";
import type { AttachmentDraft, FileAttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { AttachmentSendError } from "../src/attachments/blockBuilder.js";
import { PromptTooLargeError } from "../src/attachments/promptBudget.js";
import { createMockAgent } from "./mocks/agent.js";
import { lastPostedMessage, loadHostPanel, startChat, waitFor } from "./support/panelHostHarness.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog } from "../src/util/log.js";


const MIB = 1024 * 1024;

// ---------------------------------------------------------------- audio bytes
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const TEXT = Buffer.from("this is not audio, it is a sentence\n", "utf8");
const wav = (): Buffer => Buffer.concat([Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt "), Buffer.alloc(32)]);
const id3 = (): Buffer => Buffer.concat([Buffer.from([0x49, 0x44, 0x33]), Buffer.alloc(64)]);
const mp3FrameSync = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(64)]);
const flac = (): Buffer => Buffer.concat([Buffer.from("fLaC"), Buffer.alloc(64)]);
const ogg = (payload: string, segments = 1, headerType = 0): Buffer => {
  const head = Buffer.alloc(27);
  head.write("OggS", 0, "latin1");
  head[5] = headerType;
  head[26] = segments;
  return Buffer.concat([head, Buffer.alloc(segments), Buffer.from(payload, "latin1")]);
};
const ftyp = (major: string, ...compatible: string[]): Buffer => {
  const body = Buffer.from(`ftyp${[major, "\x00\x00\x00\x00", ...compatible].join("")}`, "latin1");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length + 4);
  return Buffer.concat([size, body]);
};
const id3Header = Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "latin1");
const repeatedId3Headers = (byteLength: number, tail?: Buffer): Buffer => {
  const count = Math.floor(byteLength / 10);
  const headers = Buffer.alloc(count * 10);
  for (let i = 0; i < count; i++) id3Header.copy(headers, i * 10);
  return tail === undefined ? headers : Buffer.concat([headers, tail]);
};

const MISMATCH = "The file contents do not match an audio file.";
const UNSUPPORTED = "This file is not a supported audio file (MP3, WAV, OGG, FLAC, M4A, AAC or Opus).";

const b64 = (buf: Uint8Array): string => Buffer.from(buf).toString("base64");
const lastAttachments = (
  posts: Record<string, unknown>[],
  chatId: string,
): { attachments: { id: string }[]; notices?: { id?: string; text: string }[] } =>
  (posts.filter((p) => p.t === "chat-attachments") as { chatId?: string }[])
    .filter((p) => p.chatId === chatId)
    .pop() as { attachments: { id: string }[]; notices?: { id?: string; text: string }[] };

// ------------------------------------------------------------------- fixtures
function fakeSpawned() {
  const spawned = {
    child: {} as ChildProcess,
    mechanism: "posix" as const,
    exited: new Promise<never>(() => {}),
    async kill() {},
    forceKill() {},
    onStderrLine() {},
    onCrash() {},
  };
  return spawned;
}

/** A real aggregate over the mock agent with the media capabilities advertised. */
async function startAggregate(deps: {
  readAttachmentBytes?: (fsPath: string) => Promise<Uint8Array>;
  resolveAttachmentPath?: (fsPath: string) => Promise<string>;
}) {
  const spawned = fakeSpawned();
  const mock = createMockAgent({
    initialize: {
      protocolVersion: 1,
      agentCapabilities: {
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      },
      agentInfo: { name: "mock", version: "0" },
      authMethods: [],
    },
  });
  const chat = createChatAggregate({
    agentDefinition: { command: "mock", args: [] },
    cwd: "/ws",
    chatId: "chat-1",
    deps: {
      spawnAgent: () => spawned,
      createConnection: (_child: ChildProcess, hooks: ChatHooks) => {
        const app = client({ name: "test" }).onNotification(methods.client.session.update, (ctx) =>
          hooks.onUpdate(ctx.params),
        );
        const conn: ClientConnection = app.connect(mock.app);
        return testV1Connection(conn);
      },
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog,
      emit: () => {},
      onStateChange: () => {},
      ...deps,
    },
  });
  await chat.start();
  return { chat, mock };
}

// ============================================================================
describe("FIX-19 gap: the real 20 MiB images + 8 MiB embedded-text prompt", () => {
  it("is rejected at send before session/new or session/prompt (ROADMAP criterion 2)", async () => {
    const { chat, mock } = await startAggregate({
      // Dialog-picked files embed via the send-time read seam, not the raw total.
      resolveAttachmentPath: async (p) => p,
      readAttachmentBytes: async () => new Uint8Array(2 * MIB).fill(0x61),
    });

    const image = (id: string, bytes: number): AttachmentDraft => ({
      id,
      name: `${id}.png`,
      size: bytes,
      sniffedMime: "image/png",
      imageBytes: new Uint8Array(bytes),
    });
    const embedded = (i: number): FileAttachmentDraft => ({
      id: `doc-${i}`,
      name: `doc-${i}.txt`,
      uri: `attachment://chat-1/doc-${i}.txt`,
      fsPath: `/ws/doc-${i}.txt`,
      size: 2 * MIB,
      mimeType: "text/plain",
      embed: true,
    });
    // 20 MiB of images (8 + 8 + 4) plus 4 x 2 MiB embedded text = 8 MiB.
    const drafts: AttachmentDraft[] = [
      image("img-a", 8 * MIB),
      image("img-b", 8 * MIB),
      image("img-c", 4 * MIB),
      embedded(0),
      embedded(1),
      embedded(2),
      embedded(3),
    ];

    await assert.rejects(
      chat.prompt("mixed budget probe", drafts),
      (error: unknown) => {
        assert.ok(error instanceof PromptTooLargeError, `expected PromptTooLargeError, got ${String(error)}`);
        assert.match(
          error.message,
          /^this prompt is too large to send \(\d+\.\d MiB; the limit is 32 MiB\)\. Remove or shrink an attachment and try again\.$/,
        );
        return true;
      },
    );

    assert.equal(mock.received.sessionNew.length, 0, "no session was created");
    assert.equal(mock.received.prompt.length, 0, "the oversized frame never reached the wire");
    chat.dispose();
  });

  it("the same mix carried as client-file bytes is rejected earlier by the 20 MiB raw total", async () => {
    const { chat, mock } = await startAggregate({});
    const bytesDraft = (id: string, kind: "image" | "file", bytes: number): AttachmentDraft => ({
      id,
      name: `${id}.${kind === "image" ? "png" : "txt"}`,
      size: bytes,
      kind,
      bytes: new Uint8Array(bytes).fill(0x61),
      ...(kind === "image" ? { mimeType: "image/png" } : { mimeType: "text/plain" }),
    });
    const drafts: AttachmentDraft[] = [
      bytesDraft("img-a", "image", 8 * MIB),
      bytesDraft("img-b", "image", 8 * MIB),
      bytesDraft("img-c", "image", 4 * MIB),
      bytesDraft("doc-0", "file", 2 * MIB),
      bytesDraft("doc-1", "file", 2 * MIB),
      bytesDraft("doc-2", "file", 2 * MIB),
      bytesDraft("doc-3", "file", 2 * MIB),
    ];

    await assert.rejects(chat.prompt("bytes-path mix", drafts), (error: unknown) => {
      assert.ok(
        error instanceof AttachmentSendError,
        `the raw 20 MiB total rejects first, got ${String(error)}`,
      );
      assert.match(error.failures[0]!.reason, /exceed the total budget for this message/);
      return true;
    });
    assert.equal(mock.received.sessionNew.length, 0);
    assert.equal(mock.received.prompt.length, 0, "no wire frame on the bytes path either");
    chat.dispose();
  });
});

// ============================================================================
describe("FIX-20 gap: every advertised audio family through ACCEPT", () => {
  const accepted: [string, string, () => Buffer, string][] = [
    ["MP3 ID3", "clip.mp3", id3, "audio/mpeg"],
    ["MP3 frame sync", "clip.mp3", mp3FrameSync, "audio/mpeg"],
    ["WAV", "clip.wav", wav, "audio/wav"],
    ["FLAC", "clip.flac", flac, "audio/flac"],
    ["Ogg Opus", "clip.opus", () => ogg("OpusHead"), "audio/opus"],
    ["Ogg Vorbis", "clip.ogg", () => ogg("\x01vorbis"), "audio/ogg"],
    ["M4A major brand", "clip.m4a", () => ftyp("M4A "), "audio/mp4"],
    ["M4A compatible brand", "clip.m4a", () => ftyp("mp42", "M4A "), "audio/mp4"],
    ["AAC ADTS", "clip.aac", () => Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x00, 0x1f, 0xfc]), "audio/aac"],
    ["AAC ADIF", "clip.aac", () => Buffer.from("ADIF\x00\x00\x00\x00", "latin1"), "audio/aac"],
    ["ID3 chain + FLAC payload", "clip.mp3", () => repeatedId3Headers(100 * 1024, flac()), "audio/flac"],
  ];

  for (const [label, fileName, bytes, expected] of accepted) {
    it(`accepts ${label} with the host-sniffed ${expected}, ignoring the declared MIME`, () => {
      const { list, accepted: draft, rejection } = appendClientFile([], {
        bytes: bytes(),
        fileName,
        // A lying declared MIME must not survive; the sniffed value wins.
        declaredMime: "audio/mpeg",
      });
      assert.equal(rejection, undefined, `${label}: unexpected rejection ${rejection}`);
      assert.equal(draft?.kind, "audio", `${label}: kind`);
      assert.equal(draft?.mimeType, expected, `${label}: sniffed MIME`);
      assert.equal(list.length, 1, `${label}: exactly one draft kept`);
    });
  }

  const rejected: [string, string, () => Buffer, string][] = [
    ["PNG named .mp3", "clip.mp3", () => Buffer.from(PNG_1X1), MISMATCH],
    ["plain text named .mp3", "clip.mp3", () => TEXT, MISMATCH],
    ["Ogg Theora", "movie.ogg", () => ogg("\x80theora"), UNSUPPORTED],
    ["generic ftyp isom", "clip.m4a", () => ftyp("isom"), UNSUPPORTED],
    ["truncated Ogg header", "clip.ogg", () => Buffer.from("OggS", "latin1"), UNSUPPORTED],
    ["truncated ftyp box", "clip.m4a", () => Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from("ftyp", "latin1")]), UNSUPPORTED],
    ["ID3 declaring more bytes than the file", "clip.mp3", () => Buffer.concat([Buffer.from("ID3\x04\x00\x00\x7f\x7f\x7f\x7f", "latin1"), TEXT]), UNSUPPORTED],
    ["truncated ID3 header", "clip.mp3", () => Buffer.from("ID3\x04\x00", "latin1"), UNSUPPORTED],
  ];

  for (const [label, fileName, bytes, copy] of rejected) {
    it(`rejects ${label} at accept with the exact copy and retains nothing`, () => {
      const existing: AttachmentDraft[] = [
        { id: "att-keep", name: "ok.txt", size: TEXT.byteLength, kind: "file", bytes: TEXT },
      ];
      const { list, accepted: draft, rejection } = appendClientFile(existing, {
        bytes: bytes(),
        fileName,
        declaredMime: "audio/mpeg",
      });
      assert.equal(draft, undefined, `${label}: nothing accepted`);
      assert.equal(rejection, copy, `${label}: visible copy`);
      assert.deepEqual(list.map((a) => a.id), ["att-keep"], `${label}: the valid remainder is untouched`);
    });
  }
});

// ============================================================================
describe("FIX-20 gap: the visible rejection reaches the host panel", () => {
  it("posts the contents-mismatch notice for a .mp3 claim over PNG bytes", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    await h.receive({
      command: "chat/attach-client-file",
      chatId,
      bytesBase64: b64(PNG_1X1),
      name: "clip.mp3",
      mimeType: "audio/mpeg",
    });
    await waitFor(() => [...h.posts].reverse().find((p) => p.t === "chat-attachments"));
    const dto = lastAttachments(h.posts, chatId);
    assert.equal(dto.attachments.length, 0, "no chip for rejected audio");
    assert.equal(
      lastPostedMessage(h, chatId)?.text,
      `File not attached: ${MISMATCH}`,
      `visible mismatch message — got ${lastPostedMessage(h, chatId)?.text}`,
    );

    // The next valid pick still lands: the rejection did not poison the draft.
    await h.receive({
      command: "chat/attach-client-file",
      chatId,
      bytesBase64: b64(wav()),
      name: "clip.mp3",
      mimeType: "audio/mpeg",
    });
    await waitFor(() => lastAttachments(h.posts, chatId).attachments.length === 1);
    assert.equal(lastAttachments(h.posts, chatId).attachments.length, 1, "valid audio still accepted");
  });

  it("posts the supported-list notice for an unsupported container", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    await h.receive({
      command: "chat/attach-client-file",
      chatId,
      bytesBase64: b64(ogg("\x80theora")),
      name: "movie.ogg",
      mimeType: "audio/ogg",
    });
    await waitFor(() => [...h.posts].reverse().find((p) => p.t === "chat-attachments"));
    const dto = lastAttachments(h.posts, chatId);
    assert.equal(dto.attachments.length, 0, "no chip for unsupported audio");
    assert.equal(lastPostedMessage(h, chatId)?.text, `File not attached: ${UNSUPPORTED}`,
      `visible supported-list message — got ${lastPostedMessage(h, chatId)?.text}`,
    );
  });
});
