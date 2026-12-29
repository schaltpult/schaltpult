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
import { noopLog } from "../src/util/log.js";

type AcceptResult = { ok: true; id: string } | { ok: false; rejection: string };
type ReadingEntry = DraftDisplayFacts & { id: string; via: ReadingVia };
type StoreState = {
  drafts: AttachmentDraft[];
  acceptResults: AcceptResult[];
  reading: ReadingEntry[];
  next: () => AcceptResult;
};

const kindOfDraft = (draft: AttachmentDraft): DraftDisplayFacts["kind"] =>
  draft.kind;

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
  const store: ByteOwnership = {
    acceptClientFile() { throw new Error("uploadIngress fake: acceptClientFile is not configured"); },
    acceptPastedImage() { throw new Error("uploadIngress fake: acceptPastedImage is not configured"); },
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
    describeDrafts() { return []; },
    cloneDraft() { return undefined; },
    onChange() { return () => {}; },
    resolveDraft() { return { ok: false, reason: "unavailable" }; },
    transfer() { return false; },
    transferOwner() { return []; },
    holdsAll() { return false; },
    recoverToDraft() { return undefined; },
    retainDrafts() { return 0; },
    rebindRetained() { return 0; },
    releaseTab() {},
    retireChat() {},
    releaseOwner() {},
    ownerOf() { return undefined; },
    size() { return state.drafts.length + state.reading.length; },
    dispose() {},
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
  };
  return { store, state };
}

type Raised = { code: string; scope: unknown; params: unknown; opts: { key?: string } | undefined };

function harness(
  store: ByteOwnership,
  caps: { image?: boolean } | null = { image: true },
  options: { tabId?: string } = {},
) {
  const frames: Array<Record<string, unknown>> = [];
  const raised: Raised[] = [];
  const cleared: string[] = [];
  const ingress = createUploadIngress({
    bytes: () => store,
    hasChat: chatId => chatId === "chat-1",
    capabilities: () => caps,
    post: frame => frames.push(frame),
    log: noopLog,
    ...(options.tabId !== undefined ? { tabId: options.tabId } : {}),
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

const chip = (id: string, name: string, image = false): AttachmentDraft =>
  image
    ? { id, name, size: 3, kind: "image", mimeType: "image/png", bytes: new Uint8Array(3) }
    : { id, name, size: 3, kind: "file", bytes: new Uint8Array(3) };

describe("upload ingress: bytes and refusals", () => {

  it("accumulates three picker rejections as three keyed messages", async () => {
    let nth = 0;
    const { store } = fakeStore((_owner, state) => {
      state.next = () => ({ ok: false, rejection: `no ${nth++}` });
    });
    const { ingress, raised } = harness(store);
    for (let i = 0; i < 3; i++) await ingress.ingestClientFile("chat-1", "tab", { bytesBase64: "YQ==" });
    assert.deepEqual(raised.map(r => r.params), [
      { kind: "file", reason: "no 0" },
      { kind: "file", reason: "no 1" },
      { kind: "file", reason: "no 2" },
    ]);
    assert.deepEqual(raised.map(r => r.opts?.key), [
      "attachment-not-added:chat-1:file:0",
      "attachment-not-added:chat-1:file:1",
      "attachment-not-added:chat-1:file:2",
    ]);
    assert.deepEqual(raised[0]!.scope, { kind: "field", chatId: "chat-1", field: "composer" });
  });

  it("a paste rejection replaces its one message; picker rejections keep their own", async () => {
    let note = 0;
    const { store } = fakeStore((_owner, state) => {
      state.next = () => {
        const call = note++;
        return call === 0
          ? { ok: false, rejection: "picker" }
          : { ok: false, rejection: `paste ${call}` };
      };
    });
    const { ingress, raised } = harness(store);
    await ingress.ingestClientFile("chat-1", "tab", { bytesBase64: "YQ==" });
    await ingress.ingestPastedImage("chat-1", "tab", { bytesBase64: "YQ==" });
    await ingress.ingestPastedImage("chat-1", "tab", { bytesBase64: "YQ==" });
    assert.deepEqual(raised.map(r => r.params), [
      { kind: "file", reason: "picker" },
      { kind: "image", reason: "paste 1" },
      { kind: "image", reason: "paste 2" },
    ]);
    assert.equal(raised[1]!.opts?.key, raised[2]!.opts?.key, "one paste slot: the next rejection replaces it");
  });

  it("an accepted picker file raises nothing and still projects the chip frame", async () => {
    let step = 0;
    const { store } = fakeStore((_owner, state) => {
      const call = step++;
      state.next = () => call === 0
        ? { ok: false, rejection: "paste first" }
        : call === 1
          ? { ok: false, rejection: "picker" }
          : { ok: true, id: "up-fake-1" };
    });
    const { ingress, frames, raised } = harness(store);
    await ingress.ingestPastedImage("chat-1", "tab", { bytesBase64: "YQ==" });
    await ingress.ingestClientFile("chat-1", "tab", { bytesBase64: "YQ==" });
    const before = raised.length;
    await ingress.ingestClientFile("chat-1", "tab", { bytesBase64: "YQ==" });
    assert.equal(raised.length, before, "an accepted file raises no refusal");
    assert.equal(frames.at(-1)!.t, "chat-attachments");
    assert.equal(frames.at(-1)!.notices, undefined, "the chip frame carries no display notices");
  });

  it("an accepted picker image clears the picker notices and leaves a paste notice (by ingress, not kind)", async () => {
    let step = 0;
    const { store } = fakeStore((_owner, state) => {
      const call = step++;
      state.next = () => call === 0
        ? { ok: false, rejection: "paste" }
        : call === 1
          ? { ok: false, rejection: "picker" }
          : { ok: true, id: "up-fake-1" };
    });
    const { ingress, cleared } = harness(store);
    await ingress.ingestPastedImage("chat-1", "tab", { bytesBase64: "YQ==" });
    await ingress.ingestClientFile("chat-1", "tab", { bytesBase64: "YQ==" });
    await ingress.ingestClientFile("chat-1", "tab", { bytesBase64: "YQ==", fileName: "a.png" });
    assert.deepEqual(cleared, ["attachment-not-added:chat-1:file:0"], "only the picker notice retires");
  });

  it("with a tab, notices are keyed and targeted per tab", async () => {
    const { store } = fakeStore((_owner, state) => { state.next = () => ({ ok: false, rejection: "no" }); });
    const { ingress, raised } = harness(store, { image: true }, { tabId: "tabA" });
    await ingress.ingestClientFile("chat-1", "tabA", { bytesBase64: "YQ==" });
    assert.equal(raised[0]!.opts?.key, "attachment-not-added:chat-1:file:0:tab:tabA");
    assert.equal((raised[0]!.opts as { targetTabId?: string }).targetTabId, "tabA");
  });

  it("remove raises nothing and projects the chip frame", async () => {
    const { store } = fakeStore(() => {}, [chip("up-fake-1", "notes.txt")]);
    const { ingress, frames, raised } = harness(store);
    ingress.removeAttachment("chat-1", "tab", "up-fake-1");
    assert.deepEqual(raised, []);
    assert.equal(frames.at(-1)!.t, "chat-attachments");
  });
});

describe("upload ingress: chip projection", () => {
  it("projects only bounded chip keys", async () => {
    const { store } = fakeStore(() => {}, [chip("up-fake-1", "notes.txt")]);
    const { ingress } = harness(store);
    const frame = ingress.project("chat-1", { kind: "draft", tabId: "tab", chatId: "chat-1" }) as Record<string, unknown>;
    assert.deepEqual(Object.keys(frame).sort(), ["attachments", "chatId", "supported", "t"]);
    assert.deepEqual(frame.attachments, [{ id: "up-fake-1", name: "notes.txt", size: 3 }]);
  });

  it("marks an image chip imageUnsupported on a promptImage-false connection", () => {
    const { store } = fakeStore(() => {}, [chip("up-fake-1", "photo.png", true)]);
    const { ingress } = harness(store, { image: false });
    const frame = ingress.project("chat-1", { kind: "draft", tabId: "tab", chatId: "chat-1" }) as Record<string, unknown>;
    assert.equal(frame.supported, true);
    assert.equal(frame.imageUnsupported, true);
    assert.deepEqual(frame.attachments, [{
      id: "up-fake-1",
      name: "photo.png",
      size: 3,
      image: true,
      error: "Couldn't attach photo.png: this agent does not support images.",
    }]);
  });

  it("reports a connection with no capabilities as supported null", () => {
    const { store } = fakeStore(() => {});
    const { ingress } = harness(store, null);
    const frame = ingress.project("chat-1", { kind: "draft", tabId: "tab", chatId: "chat-1" }) as Record<string, unknown>;
    assert.equal(frame.supported, null);
    assert.equal(frame.imageUnsupported, undefined);
  });

  it("rides a draft's sendError verbatim into the chip error", () => {
    const { store } = fakeStore(() => {}, [{ ...chip("up-fake-1", "notes.txt"), sendError: "unavailable" } as AttachmentDraft]);
    const { ingress } = harness(store);
    const frame = ingress.project("chat-1", { kind: "draft", tabId: "tab", chatId: "chat-1" }) as Record<string, unknown>;
    assert.deepEqual((frame.attachments as Array<Record<string, unknown>>)[0]!.error, "Couldn't attach notes.txt: unavailable.");
  });
});
