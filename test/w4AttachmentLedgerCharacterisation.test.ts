// W4 S-4 characterisation: the panel and server attachment notice ledgers and
// picker-rejection counters (per-chat keys, kind-scoped accept clears, clear-all
// on send/remove, and the server's per-tab key suffix).

import assert from "node:assert/strict";
import { MAX_CLIENT_FILE_BYTES } from "../src/attachments/limits.js";
import { createUploadIngress } from "../src/server/uploadIngress.js";
import { noopLog } from "../src/util/log.js";
import {
  clearedMessageKeys,
  loadHostPanel,
  postedMessages,
  startChat,
} from "./support/panelHostHarness.js";
import type {
  ByteEntryView,
  ByteOwnership,
  DraftDisplayFacts,
  DraftOwner,
  ReadingVia,
} from "../src/application/byteOwnership.js";

const TXT = Buffer.from("plain text attachment\n", "utf8");
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
  "0000000d4944415478da63fcffff3f0000050002ff9c0f3f0000000049454e44ae426082",
  "hex",
);
const b64 = (bytes: Buffer): string => bytes.toString("base64");
const lastAttachments = (h: Parameters<typeof postedMessages>[0], chatId: string): { attachments: Array<{ id: string; name: string }> } =>
  ([...h.posts].reverse().find((p) => p.t === "chat-attachments" && p.chatId === chatId) as unknown as { attachments: Array<{ id: string; name: string }> }) ?? { attachments: [] };

describe("w4 attachment ledger characterisation: panel", () => {
  it("accumulates picker rejections by nth, clears by kind on accept, and clears all on send/remove", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      const big = Buffer.alloc(MAX_CLIENT_FILE_BYTES + 1, 0x61);
      const rejectFile = (name: string) => h.receive({
        command: "chat/attach-client-file", chatId, bytesBase64: b64(big), name,
      });
      await rejectFile("a.txt");
      await rejectFile("b.txt");
      const fileMessages = postedMessages(h).filter((m) => m.code === "attachment.not-added");
      assert.deepEqual(fileMessages.map((m) => m.key), [
        `attachment-not-added:${chatId}:file:0`,
        `attachment-not-added:${chatId}:file:1`,
      ]);
      assert.deepEqual(fileMessages.map((m) => m.text), [
        "File not attached: The file is larger than 2 MB and was not added.",
        "File not attached: The file is larger than 2 MB and was not added.",
      ]);

      await h.receive({ command: "chat/attach-client-file", chatId, bytesBase64: b64(TXT), name: "ok.txt" });
      assert.equal(lastAttachments(h, chatId).attachments.length, 1);
      let cleared = clearedMessageKeys(h);
      for (const message of fileMessages) assert.ok(cleared.includes(message.key), `accept clears ${message.key}`);

      // The counter is not reset by acceptance: the next rejection is nth 2.
      await rejectFile("c.txt");
      const third = postedMessages(h).filter((m) => m.code === "attachment.not-added").at(-1)!;
      assert.equal(third.key, `attachment-not-added:${chatId}:file:2`);

      const rejectPaste = async (text: string) => h.receive({
        command: "chat/attach-paste-image",
        chatId,
        bytesBase64: b64(Buffer.from(text)),
        mime: "image/png",
      });
      await rejectPaste("not an image");
      await rejectPaste("still not an image");
      const pasteMessages = postedMessages(h).filter((m) => m.key === `attachment-not-added:${chatId}:image`);
      assert.equal(pasteMessages.length, 2, "each rejection posts the same single paste slot");
      assert.match(pasteMessages.at(-1)!.text, /^Image not attached:/);

      await h.receive({ command: "chat/attach-paste-image", chatId, bytesBase64: b64(PNG), mime: "image/png" });
      cleared = clearedMessageKeys(h);
      assert.ok(cleared.includes(`attachment-not-added:${chatId}:image`), "accept clears only the paste kind");

      await rejectFile("d.txt");
      const fourth = postedMessages(h).filter((m) => m.code === "attachment.not-added").at(-1)!;
      assert.equal(fourth.key, `attachment-not-added:${chatId}:file:3`);
      await h.receive({ command: "chat/send", chatId, text: "hello" });
      cleared = clearedMessageKeys(h);
      assert.ok(cleared.includes(fourth.key), "send clears all attachment notices");

      await rejectFile("e.txt");
      const fifth = postedMessages(h).filter((m) => m.code === "attachment.not-added").at(-1)!;
      assert.equal(fifth.key, `attachment-not-added:${chatId}:file:4`);
      await h.receive({ command: "chat/attach-remove", chatId, attachmentId: "unknown-id" });
      cleared = clearedMessageKeys(h);
      assert.ok(cleared.includes(fifth.key), "remove clears all attachment notices");
    } finally {
      h.dispose();
    }
  });
});

type AcceptResult = { ok: true; id: string } | { ok: false; rejection: string };
type ReadingEntry = DraftDisplayFacts & { id: string; via: ReadingVia };
type StoreState = {
  drafts: Array<{ id: string; name: string; size?: number }>;
  reading: ReadingEntry[];
  results: AcceptResult[];
  next: () => AcceptResult;
};

function fakeStore(): { store: ByteOwnership; state: StoreState } {
  let acceptSeq = 0;
  let readSeq = 0;
  const state: StoreState = {
    drafts: [],
    reading: [],
    results: [],
    next: () => ({ ok: true, id: `up-${++acceptSeq}` }),
  };
  const store = {
    beginReading(_owner: DraftOwner, input: DraftDisplayFacts & { via: ReadingVia }) {
      const id = `read-${++readSeq}`;
      state.reading.push({ id, name: input.name, size: input.size, kind: input.kind, via: input.via });
      return id;
    },
    completeReading(_owner: DraftOwner, id: string, input: { bytes: Uint8Array }) {
      assert.ok(input.bytes.byteLength >= 0);
      const result = state.next();
      state.results.push(result);
      const entry = state.reading.find((candidate) => candidate.id === id);
      if (entry !== undefined) state.reading.splice(state.reading.indexOf(entry), 1);
      if (result.ok) state.drafts.push({ id: result.id, name: entry?.name ?? "x", size: entry?.size });
      return result.ok ? { ok: true } : { ok: false, rejection: result.rejection };
    },
    remove(_owner: DraftOwner, id: string) {
      const index = state.drafts.findIndex((draft) => draft.id === id);
      if (index < 0) return false;
      state.drafts.splice(index, 1);
      return true;
    },
    classifyId(id: string) {
      return state.drafts.some((draft) => draft.id === id) ? "own" as const : "unusable" as const;
    },
    entriesOf(): ByteEntryView[] {
      return [
        ...state.drafts.map((draft) => ({ id: draft.id, name: draft.name, size: draft.size ?? 0, kind: "file" as const, state: "ready" as const })),
        ...state.reading.map((entry) => ({ ...entry, state: "reading" as const })),
      ];
    },
  } as unknown as ByteOwnership;
  return { store, state };
}

function serverHarness(tabId: string | undefined) {
  const { store, state } = fakeStore();
  const raised: Array<{ code: string; key?: string; targetTabId?: string; params?: unknown }> = [];
  const cleared: string[] = [];
  const ingress = createUploadIngress({
    bytes: () => store,
    hasChat: (chatId) => chatId === "chat-1",
    capabilities: () => ({ image: true }),
    post: () => {},
    log: noopLog,
    refusals: () => ({
      raise: (code, _scope, params, opts) => {
        raised.push({ code, key: opts?.key, targetTabId: opts?.targetTabId, params });
        return undefined;
      },
      clear: (key) => { cleared.push(key); return true; },
    }),
    ...(tabId !== undefined ? { tabId } : {}),
  });
  return { ingress, state, raised, cleared };
}

describe("w4 attachment ledger characterisation: server ingress", () => {
  it("keeps per-tab keys, nth picker rejections, kind-scoped accepts and clear-all", async () => {
    const h = serverHarness("tab-1");
    h.state.next = () => ({ ok: false, rejection: "not allowed" });
    await h.ingress.ingestClientFile("chat-1", "tab-1", { bytesBase64: b64(TXT), fileName: "a.txt" });
    await h.ingress.ingestClientFile("chat-1", "tab-1", { bytesBase64: b64(TXT), fileName: "b.txt" });
    assert.deepEqual(h.raised.map((r) => r.key), [
      "attachment-not-added:chat-1:file:0:tab:tab-1",
      "attachment-not-added:chat-1:file:1:tab:tab-1",
    ]);
    assert.deepEqual(h.raised.map((r) => r.targetTabId), ["tab-1", "tab-1"]);
    assert.deepEqual(h.raised.map((r) => r.params), [
      { kind: "file", reason: "not allowed" },
      { kind: "file", reason: "not allowed" },
    ]);

    h.state.next = () => ({ ok: true, id: "up-ok" });
    await h.ingress.ingestClientFile("chat-1", "tab-1", { bytesBase64: b64(TXT), fileName: "ok.txt" });
    assert.deepEqual(h.cleared, [
      "attachment-not-added:chat-1:file:0:tab:tab-1",
      "attachment-not-added:chat-1:file:1:tab:tab-1",
    ]);

    h.state.next = () => ({ ok: false, rejection: "bad image" });
    await h.ingress.ingestPastedImage("chat-1", "tab-1", { bytesBase64: b64(Buffer.from("x")), fileName: "x.png" });
    assert.deepEqual(h.raised.at(-1)?.key, "attachment-not-added:chat-1:image:tab:tab-1");
    h.cleared.length = 0;
    h.state.next = () => ({ ok: false, rejection: "bad image 2" });
    await h.ingress.ingestPastedImage("chat-1", "tab-1", { bytesBase64: b64(Buffer.from("y")), fileName: "y.png" });
    h.cleared.length = 0;
    h.state.next = () => ({ ok: true, id: "up-paste" });
    await h.ingress.ingestPastedImage("chat-1", "tab-1", { bytesBase64: b64(PNG), fileName: "ok.png" });
    assert.deepEqual(h.cleared, ["attachment-not-added:chat-1:image:tab:tab-1"]);

    h.cleared.length = 0;
    h.state.next = () => ({ ok: false, rejection: "no" });
    await h.ingress.ingestClientFile("chat-1", "tab-1", { bytesBase64: b64(TXT), fileName: "c.txt" });
    h.cleared.length = 0;
    h.ingress.removeAttachment("chat-1", "tab-1", "unknown");
    assert.deepEqual(h.cleared, ["attachment-not-added:chat-1:file:2:tab:tab-1"]);

    h.state.next = () => ({ ok: false, rejection: "no" });
    await h.ingress.ingestClientFile("chat-1", "tab-1", { bytesBase64: b64(TXT), fileName: "d.txt" });
    h.cleared.length = 0;
    h.ingress.projectAttachments("chat-1", "tab-1");
    assert.deepEqual(h.cleared, ["attachment-not-added:chat-1:file:3:tab:tab-1"]);
  });

  it("without a tab id the keys carry no tab suffix", async () => {
    const h = serverHarness(undefined);
    h.state.next = () => ({ ok: false, rejection: "no" });
    await h.ingress.ingestClientFile("chat-1", "tab-1", { bytesBase64: b64(TXT), fileName: "a.txt" });
    assert.equal(h.raised[0]?.key, "attachment-not-added:chat-1:file:0");
    assert.equal(h.raised[0]?.targetTabId, undefined);
  });
});
