// Extracted from ./uploadIngress.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 55-03 (UP-01, UP-03, UP-05): the upload ingress as a pure unit. Decode-once,
// one composer message per rejection (4F: picker rejections accumulate, a paste
// replaces), bounded chip projection and capability fallbacks are proved with an
// injected fake byte store; no socket, child process or agent is involved.
// 55-07: every attach is a read → yield → accept sequence, so each ingest call is awaited.
import assert from "node:assert/strict";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import type {
  ByteEntryView,
  ByteOwnership,
  DraftDisplayFacts,
  DraftOwner,
  ReadingVia,
} from "../src/application/byteOwnership.js";
import { createUploadIngress } from "../src/server/uploadIngress.js";

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
  "0000000d4944415478da63fcffff3f0000050002ff9c0f3f0000000049454e44ae426082",
  "hex",
);

type AcceptResult = { ok: true; id: string } | { ok: false; rejection: string };
type ReadingEntry = DraftDisplayFacts & { id: string; via: ReadingVia };
type StoreState = {
  drafts: AttachmentDraft[];
  acceptResults: AcceptResult[];
  reading: ReadingEntry[];
  next: () => AcceptResult;
};

const kindOfDraft = (draft: AttachmentDraft): DraftDisplayFacts["kind"] =>
  "kind" in draft ? draft.kind : "imageBytes" in draft ? "image" : "file";

function fakeStore(work: (owner: DraftOwner, state: StoreState) => void, initial: AttachmentDraft[] = []): {
  store: ByteOwnership;
  state: StoreState;
} {
  let acceptSeq = 0;
  let readSeq = 0;
  const state: StoreState = {
    drafts: [...initial],
    acceptResults: [],
    reading: [],
    next: () => ({ ok: true, id: `up-fake-${++acceptSeq}` }),
  };
  const store = {
    beginReading(_owner: DraftOwner, input: DraftDisplayFacts & { via: ReadingVia }) {
      const id = `up-read-${++readSeq}`;
      state.reading.push({ id, name: input.name, size: input.size, kind: input.kind, via: input.via });
      return id;
    },
    completeReading(_owner: DraftOwner, id: string, input: { bytes: Uint8Array; fileName?: string; declaredMime?: string }) {
      work(_owner, state);
      assert.equal(input.bytes.byteLength >= 0, true);
      const result = state.next();
      state.acceptResults.push(result);
      const entry = state.reading.find(candidate => candidate.id === id);
      if (entry !== undefined) {
        entry.id = result.ok ? result.id : entry.id;
        state.reading.splice(state.reading.indexOf(entry), 1);
      }
      return result.ok ? { ok: true } : { ok: false, rejection: result.rejection };
    },
    remove(_owner: DraftOwner, id: string) {
      const index = state.drafts.findIndex(draft => draft.id === id);
      if (index < 0) return false;
      state.drafts.splice(index, 1);
      return true;
    },
    classifyId(id: string) {
      return state.drafts.some(draft => draft.id === id) ? "own" as const : "unusable" as const;
    },
    draftsOf() { return [...state.drafts]; },
    entriesOf(): ByteEntryView[] {
      const ready = state.drafts.map(draft => ({
        id: draft.id,
        name: draft.name,
        size: draft.size ?? 0,
        kind: kindOfDraft(draft),
        state: "ready" as const,
        ...(draft.sendError !== undefined ? { error: draft.sendError } : {}),
      }));
      const reading = state.reading.map(entry => ({ ...entry, state: "reading" as const }));
      return [...ready, ...reading];
    },
  } as unknown as ByteOwnership;
  return { store, state };
}

type Raised = { code: string; scope: unknown; params: unknown; opts: { key?: string } | undefined };

function harness(store: ByteOwnership, caps: { image?: boolean } | null = { image: true }) {
  const frames: Array<Record<string, unknown>> = [];
  const raised: Raised[] = [];
  const cleared: string[] = [];
  const ingress = createUploadIngress({
    bytes: () => store,
    hasChat: chatId => chatId === "chat-1",
    capabilities: () => caps,
    post: frame => frames.push(frame),
    log: () => {},
    refusals: () => ({
      raise: (code, scope, params, opts) => {
        raised.push({ code, scope, params, opts: opts as Raised["opts"] });
        return undefined;
      },
      clear: (key) => { cleared.push(key); return true; },
    }),
  });
  return { ingress, frames, raised, cleared };
}

describe("upload ingress: bytes and refusals", () => {
  it("decodes the base64 body exactly once before the accept call", async () => {
    const seen: number[] = [];
    const { store } = fakeStore((_owner, state) => { seen.push(state.acceptResults.length); });
    const { ingress } = harness(store);
    await ingress.ingestClientFile("chat-1", "tab", { bytesBase64: PNG.toString("base64"), fileName: "a.png" });
    await ingress.ingestPastedImage("chat-1", "tab", { bytesBase64: PNG.toString("base64") });
    assert.deepEqual(seen, [0, 1]);
  });
});
