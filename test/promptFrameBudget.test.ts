// FIX-19 (29-02): the exact serialized session/prompt frame budget. The gate
// measures the full JSON-RPC request (plus newline), rejects the whole prompt
// before session/new or session/prompt, and leaves the draft and chips intact.

import assert from "node:assert/strict";
import type { ContentBlock } from "@agentclientprotocol/sdk/unstable";
import { DEFAULT_MAX_MESSAGE_BYTES, ndJsonStream } from "@agentclientprotocol/sdk/unstable";
import {
  MAX_PROMPT_FRAME_BYTES,
  PROMPT_SESSION_ID_RESERVE_BYTES,
  PromptTooLargeError,
  promptFrameBytes,
} from "../src/attachments/promptBudget.js";
import { loadHostPanel, startChat, flushTwice, waitFor } from "./support/panelHostHarness.js";

const MIB = 1024 * 1024;

const textBlock = (text: string): ContentBlock => ({ type: "text", text });

const errorNoticePosts = (posts: Record<string, unknown>[]): { text: string; tone?: string }[] =>
  posts
    .filter((p) => p.t === "op" && (p.op as { item?: { type?: string } }).item?.type === "notice")
    .map((p) => {
      const item = (p.op as { item: { text: string; tone?: string } }).item;
      return { text: item.text, ...(item.tone !== undefined ? { tone: item.tone } : {}) };
    });

const lastAttachments = (posts: Record<string, unknown>[], chatId: string) =>
  (posts.filter((p) => p.t === "chat-attachments") as { chatId?: string; attachments: { id: string; error?: string }[] }[])
    .filter((p) => p.chatId === chatId)
    .pop();

/** One real-size mixed prompt (20 MiB images + 8 MiB embedded text), built
 * once per process from strings — no repeated 28 MiB allocation. */
let realSizePrompt: ContentBlock[] | undefined;
function realSizeBlocks(): ContentBlock[] {
  if (realSizePrompt !== undefined) return realSizePrompt;
  const b64Total = Math.ceil((20 * MIB) / 3) * 4;
  const part = Math.floor(b64Total * 0.4);
  realSizePrompt = [
    { type: "image", data: "A".repeat(part), mimeType: "image/png" },
    { type: "image", data: "A".repeat(part), mimeType: "image/png" },
    { type: "image", data: "A".repeat(b64Total - 2 * part), mimeType: "image/png" },
    {
      type: "resource",
      resource: { uri: "attachment://t/8mib.txt", text: "a".repeat(8 * MIB), mimeType: "text/plain" },
    },
  ];
  return realSizePrompt;
}

describe("promptFrameBytes measures the exact serialized frame (FIX-19)", () => {
  it("counts the full JSON-RPC request plus its trailing newline, not the blocks alone", () => {
    const blocks = [textBlock("hello")];
    const expected = Buffer.byteLength(
      JSON.stringify({
        jsonrpc: "2.0",
        id: Number.MAX_SAFE_INTEGER,
        method: "session/prompt",
        params: { sessionId: "s-1", prompt: blocks },
      }) + "\n",
      "utf8",
    );
    assert.equal(promptFrameBytes("s-1", blocks), expected);
    assert.ok(
      promptFrameBytes("s-1", blocks) > Buffer.byteLength(JSON.stringify(blocks), "utf8"),
      "the envelope and newline are part of the frame",
    );
  });

  it("counts UTF-8 bytes, not UTF-16 code units", () => {
    const ascii = promptFrameBytes("s", [textBlock("abc")]);
    const multibyte = promptFrameBytes("s", [textBlock("äöü")]);
    assert.equal(multibyte - ascii, 3, "each character is 3 UTF-8 bytes");
  });

  it("changes with text, base64 data, block keys and the session id", () => {
    const base = promptFrameBytes("s", [textBlock("a")]);
    assert.notEqual(promptFrameBytes("s", [textBlock("a!")]), base, "text");
    assert.notEqual(promptFrameBytes("s2", [textBlock("a")]), base, "session id");
    assert.notEqual(
      promptFrameBytes("s", [{ type: "image", data: "AAAA", mimeType: "image/png" }]),
      promptFrameBytes("s", [{ type: "image", data: "AAAAA", mimeType: "image/png" }]),
      "base64 data",
    );
    assert.notEqual(
      promptFrameBytes("s", [{ type: "resource", resource: { uri: "attachment://a/t.txt", text: "t", mimeType: "text/plain" } }]),
      promptFrameBytes("s", [{ type: "resource", resource: { uri: "attachment://a/t.txt", text: "t" } }]),
      "block keys",
    );
  });

  it("the real-size 20 MiB images + 8 MiB embedded-text prompt exceeds 32 MiB", () => {
    const blocks = realSizeBlocks();
    const frameBytes = promptFrameBytes("s", blocks);
    assert.ok(frameBytes > MAX_PROMPT_FRAME_BYTES, `frame ${frameBytes} must exceed ${MAX_PROMPT_FRAME_BYTES}`);
    assert.ok(
      frameBytes > MAX_PROMPT_FRAME_BYTES + MIB / 2,
      "the gross overshoot is not a boundary artefact",
    );
    assert.equal(new PromptTooLargeError(frameBytes).frameBytes, frameBytes);
  });
});

describe("aggregate gate: exact boundary and no wire side effect (FIX-19)", () => {
  const text = "boundary probe";
  const frameAtLimit = () =>
    promptFrameBytes("", [textBlock(text)]) + PROMPT_SESSION_ID_RESERVE_BYTES;

  it("a frame exactly at the injected limit passes and sends session/prompt", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      aggregateDeps: () => ({ maxPromptFrameBytes: frameAtLimit() }),
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    assert.equal(h.toolsFor(chatId).mock.received.prompt.length, 1, "the exact-limit frame is sent");
    await flushTwice();
  });

  it("one byte over rejects before session/new and session/prompt", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      aggregateDeps: () => ({ maxPromptFrameBytes: frameAtLimit() - 1 }),
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text });
    await waitFor(() => [...h.posts].reverse().find((p) => p.t === "prompt-error"));
    await flushTwice();
    const mock = h.toolsFor(chatId).mock;
    assert.equal(mock.received.sessionNew.length, 0, "no session was created");
    assert.equal(mock.received.prompt.length, 0, "no prompt frame reached the wire");
    const errPost = [...h.posts].reverse().find((p) => p.t === "prompt-error") as { draft: string } | undefined;
    assert.equal(errPost?.draft, text, "the draft is restored");
    const notices = errorNoticePosts(h.posts);
    assert.equal(notices.length, 1, "exactly one host notice");
    assert.equal(notices[0]!.tone, "error");
    assert.match(notices[0]!.text, /^prompt failed: this prompt is too large to send \(\d+\.\d MiB; the limit is 32 MiB\)\. Remove or shrink an attachment and try again\.$/);
  });

  it("an oversized prompt keeps the draft and every chip without chip errors", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      // Any real prompt exceeds this; the fixture stays tiny.
      aggregateDeps: () => ({ maxPromptFrameBytes: 64 }),
      pickAttachments: async () => [{ fsPath: "/w/notes.txt" }],
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const before = lastAttachments(h.posts, chatId)!.attachments.map((a) => a.id);
    assert.equal(before.length, 1, "one chip is present before the send");

    await h.receive({ command: "chat/send", chatId, text: "keep me", attachmentIds: before });
    await waitFor(() => [...h.posts].reverse().find((p) => p.t === "prompt-error"));
    await flushTwice();

    const mock = h.toolsFor(chatId).mock;
    assert.equal(mock.received.sessionNew.length, 0);
    assert.equal(mock.received.prompt.length, 0);
    const errPost = [...h.posts].reverse().find((p) => p.t === "prompt-error") as { draft: string } | undefined;
    assert.equal(errPost?.draft, "keep me", "draft text restored");
    const after = lastAttachments(h.posts, chatId)!.attachments;
    assert.deepEqual(after.map((a) => a.id), before, "every chip remains");
    assert.deepEqual(after.map((a) => a.error), [undefined], "no fabricated per-chip error");
    const notices = errorNoticePosts(h.posts);
    assert.equal(notices.length, 1, "one whole-prompt notice");
    assert.equal(notices[0]!.tone, "error");
  });

  it("re-measures with the agent-minted session id before the wire (WR-02)", async () => {
    const text = "first send";
    const longId = "s".repeat(PROMPT_SESSION_ID_RESERVE_BYTES + 64);
    const provisional =
      promptFrameBytes("", [textBlock(text)]) + PROMPT_SESSION_ID_RESERVE_BYTES;
    const h = loadHostPanel(
      () => ({ newSession: () => ({ sessionId: longId }) }),
      undefined,
      { aggregateDeps: () => ({ maxPromptFrameBytes: provisional }) },
    );
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text });
    await waitFor(() => [...h.posts].reverse().find((p) => p.t === "prompt-error"));
    await flushTwice();

    const mock = h.toolsFor(chatId).mock;
    assert.equal(mock.received.sessionNew.length, 1, "the provisional reserve allowed session/new");
    assert.equal(mock.received.prompt.length, 0, "the exact frame never reached the wire");
    const errPost = [...h.posts].reverse().find((p) => p.t === "prompt-error") as { draft: string } | undefined;
    assert.equal(errPost?.draft, text, "the draft is restored");
    const notices = errorNoticePosts(h.posts).filter((n) => n.text.startsWith("prompt failed:"));
    assert.equal(notices.length, 1, "exactly one whole-prompt notice");
    assert.match(notices[0]!.text, /^prompt failed: this prompt is too large to send/);
  });

  it("an oversized QUEUED prompt restores its draft and chips without a retry (WR-01)", async () => {
    const pending: Array<(r: { stopReason: "end_turn" }) => void> = [];
    const h = loadHostPanel(
      () => ({
        prompt: () =>
          new Promise((resolve) => {
            pending.push(resolve as (r: { stopReason: "end_turn" }) => void);
          }),
      }),
      undefined,
      {
        aggregateDeps: () => ({ maxPromptFrameBytes: 512 }),
        pickAttachments: async () => [{ fsPath: "/w/notes.txt" }],
      },
    );
    const chatId = await startChat(h);
    // The first turn stays in flight, so the next send is queued.
    await h.receive({ command: "chat/send", chatId, text: "hello" });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.length === 1);

    await h.receive({ command: "chat/attach", chatId });
    const chips = lastAttachments(h.posts, chatId)!.attachments.map((a) => a.id);
    assert.equal(chips.length, 1, "one chip before queueing");

    const big = "x".repeat(4000);
    await h.receive({ command: "chat/send", chatId, text: big, attachmentIds: chips });
    await waitFor(() =>
      h.posts.some((p) => p.t === "queued-prompts" && (p as { count?: number }).count === 1),
    );
    assert.equal(lastAttachments(h.posts, chatId)!.attachments.length, 0, "chips were consumed at accept");

    // Settle the running turn: the queued delivery is measured and rejected.
    pending[0]!({ stopReason: "end_turn" });
    await waitFor(() =>
      [...h.posts].reverse().find(
        (p) => p.t === "prompt-error" && (p as { chatId?: string }).chatId === chatId,
      ),
    );
    await flushTwice();

    const mock = h.toolsFor(chatId).mock;
    assert.equal(mock.received.prompt.length, 1, "the oversized frame is never sent or retried");
    const err = [...h.posts].reverse().find(
      (p) => p.t === "prompt-error" && (p as { chatId?: string }).chatId === chatId,
    ) as { draft: string; reason: string };
    assert.equal(err.draft, big, "the queued text is restored");
    assert.equal(err.reason.includes("Error: "), false, "the reason carries error.message");
    assert.deepEqual(
      lastAttachments(h.posts, chatId)!.attachments.map((a) => a.id),
      chips,
      "the original chips are restored",
    );
    const notices = errorNoticePosts(h.posts).filter((n) => n.text.startsWith("prompt failed:"));
    assert.equal(notices.length, 1, "one whole-prompt notice");
    assert.match(notices[0]!.text, /^prompt failed: this prompt is too large to send/);
  });
});

describe("transport parity", () => {
  it("promptFrameBytes equals the UTF-8 byte length of the NDJSON line the SDK writes (WR-06)", async () => {
    const chunks: Uint8Array[] = [];
    const output = new WritableStream<Uint8Array>({
      write(chunk) { chunks.push(chunk); },
    });
    const input = new ReadableStream<Uint8Array>({
      start(controller) { controller.close(); },
    });
    const stream = ndJsonStream(output, input);
    const prompt: ContentBlock[] = [
      { type: "text", text: "héllo — 世界" },
      { type: "image", data: "iVBORw0KGgoAAAANSUhEUg==", mimeType: "image/png" },
      {
        type: "resource",
        resource: { uri: "attachment://chat/notes.txt", text: "embedded", mimeType: "text/plain" },
      },
    ];
    const sessionId = "session-ä-1";
    const message = {
      jsonrpc: "2.0",
      id: Number.MAX_SAFE_INTEGER,
      method: "session/prompt",
      params: { sessionId, prompt },
    };
    const writer = stream.writable.getWriter();
    await writer.write(message as never);
    await writer.close();
    const line = new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
    assert.ok(line.endsWith("\n"), "the SDK terminates each frame with a newline");
    assert.equal(promptFrameBytes(sessionId, prompt), new TextEncoder().encode(line).length);
    assert.equal(promptFrameBytes(sessionId, prompt), Buffer.byteLength(line, "utf8"));
  });

  it("the local budget is pinned to the SDK constant (IN-04)", () => {
    assert.equal(MAX_PROMPT_FRAME_BYTES, DEFAULT_MAX_MESSAGE_BYTES);
  });
});
