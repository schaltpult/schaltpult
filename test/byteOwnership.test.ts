// 55-01 (AM-14): the host byte store as a pure unit. Exact-tuple resolution,
// atomic transfer, every shared rejection leaving the store untouched, no id
// reuse, inert after dispose and a module purity guard (no fs/path/editor or
// network import may enter the byte owner).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createByteOwnership,
  parseUploadId,
  runtimeTagOf,
  type DraftOwner,
  type SubmissionOwner,
} from "../src/application/byteOwnership.js";

const SOURCE = readFileSync(join(process.cwd(), "src/application/byteOwnership.ts"), "utf8");

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const draftA: DraftOwner = { kind: "draft", tabId: "tab-a", chatId: "chat-1" };
const draftAOtherChat: DraftOwner = { kind: "draft", tabId: "tab-a", chatId: "chat-2" };
const draftB: DraftOwner = { kind: "draft", tabId: "tab-b", chatId: "chat-1" };
const submission: SubmissionOwner = { kind: "submission", chatId: "chat-1", actionId: "action-1" };

const acceptText = (store: ReturnType<typeof createByteOwnership>, owner: DraftOwner, text = "hello", fileName = "notes.txt") =>
  store.acceptClientFile(owner, { bytes: bytes(text), fileName });

const rejectionCases: Array<{ label: string; prepare(store: ReturnType<typeof createByteOwnership>): void; input: { bytes: Uint8Array; fileName?: string; declaredMime?: string }; reason: string }> = [
  {
    label: "a file over 2 MiB",
    prepare: () => {},
    input: { bytes: new Uint8Array(2 * 1024 * 1024 + 1), fileName: "big.txt" },
    reason: "The file is larger than 2 MB and was not added.",
  },
  {
    label: "an image over 8 MiB",
    prepare: () => {},
    input: { bytes: new Uint8Array(8 * 1024 * 1024 + 1), fileName: "big.png" },
    reason: "The file is larger than 8 MB and was not added.",
  },
  {
    label: "a combined total over 20 MiB",
    prepare: store => {
      for (let i = 0; i < 10; i++) {
        const result = store.acceptClientFile(draftA, { bytes: new Uint8Array(2 * 1024 * 1024), fileName: `chunk-${i}.txt` });
        assert.equal(result.ok, true);
      }
    },
    input: { bytes: new Uint8Array(2 * 1024 * 1024), fileName: "one-too-many.txt" },
    reason: "Attachments exceed the total budget for this chat — the file was not added.",
  },
  {
    label: "the 21st attachment",
    prepare: store => {
      for (let i = 0; i < 20; i++) assert.equal(acceptText(store, draftA, "x", `f-${i}.txt`).ok, true);
    },
    input: { bytes: bytes("x"), fileName: "last.txt" },
    reason: "Only 20 attachments per chat — the file was not added.",
  },
  {
    label: "an svg named .png",
    prepare: () => {},
    input: { bytes: bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'), fileName: "logo.png" },
    reason: "The file is not a supported image (PNG, JPEG, GIF or WebP) and was not added.",
  },
  {
    label: "text bytes declared as audio",
    prepare: () => {},
    input: { bytes: bytes("not audio at all"), fileName: "clip.mp3", declaredMime: "audio/mpeg" },
    reason: "The file contents do not match an audio file.",
  },
];

describe("byte ownership: ids and collisions", () => {
  it("mints a distinct runtime tag per store and never repeats an id across 10 000 accepts", () => {
    const one = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const two = createByteOwnership({ runtimeTag: "bbbbbbbb" });
    const seen = new Set<string>();
    for (let i = 0; i < 10_000; i++) {
      const result = acceptText(one, draftA, "x");
      assert.equal(result.ok, true);
      if (!result.ok) return;
      assert.match(result.id, /^up-aaaaaaaa-\d+$/);
      assert.equal(seen.has(result.id), false, `id ${result.id} was reused`);
      seen.add(result.id);
      assert.equal(one.remove(draftA, result.id), true);
    }
    assert.equal(one.size(), 0);
    const other = acceptText(two, draftA, "x");
    assert.equal(other.ok, true);
    if (other.ok) assert.match(other.id, /^up-bbbbbbbb-\d+$/);
  });
});

describe("byte ownership: shared rejections leave the store untouched", () => {
  for (const testCase of rejectionCases) {
    it(`refuses ${testCase.label} with the shared reason and no mutation`, () => {
      const store = createByteOwnership({ runtimeTag: "cccccccc" });
      testCase.prepare(store);
      const before = store.draftsOf(draftA);
      const sizeBefore = store.size();
      const result = store.acceptClientFile(draftA, testCase.input);
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.rejection, testCase.reason);
      assert.deepEqual(store.draftsOf(draftA), before);
      assert.equal(store.size(), sizeBefore);
    });
  }
});

describe("byte ownership: exact owner tuple", () => {
  it("resolves only for the tab context and chat that accepted the bytes", () => {
    const store = createByteOwnership({ runtimeTag: "dddddddd" });
    const accepted = acceptText(store, draftA);
    assert.equal(accepted.ok, true);
    if (!accepted.ok) return;
    const id = accepted.id;

    const hit = store.resolveDraft(draftA, [id]);
    assert.equal(hit.ok, true);
    if (hit.ok) {
      assert.equal(hit.drafts.length, 1);
      assert.equal(hit.drafts[0]!.id, id);
      assert.equal(hit.drafts[0]!.name, "notes.txt");
    }
    for (const [label, owner] of [
      ["another tab", draftB],
      ["another chat", draftAOtherChat],
      ["the submission kind", submission],
    ] as const) {
      assert.deepEqual(store.resolveDraft(owner, [id]), { ok: false, reason: "unavailable" }, label);
    }
    assert.deepEqual(store.resolveDraft(draftA, [id, id]), { ok: false, reason: "unavailable" }, "duplicate id");
    assert.deepEqual(store.resolveDraft(draftA, [""]), { ok: false, reason: "unavailable" }, "empty id");
    assert.deepEqual(store.resolveDraft(draftA, ["up-dddddddd-9999"]), { ok: false, reason: "unavailable" }, "unknown id");
    assert.deepEqual(store.resolveDraft(draftA, [id]), { ok: true, drafts: store.draftsOf(draftA) }, "nothing mutated");
  });
});

describe("byte ownership: transfer and release", () => {
  it("moves every owned id atomically, or none at all", () => {
    const store = createByteOwnership({ runtimeTag: "eeeeeeee" });
    const first = acceptText(store, draftA, "one");
    const second = acceptText(store, draftA, "two");
    assert.equal(first.ok && second.ok, true);
    if (!first.ok || !second.ok) return;
    const ids = [first.id, second.id];

    assert.equal(store.transfer([...ids, "up-eeeeeeee-9999"], draftA, submission), false);
    assert.equal(store.draftsOf(draftA).length, 2, "a foreign id moves nothing");
    assert.equal(store.draftsOf(submission).length, 0);

    assert.equal(store.transfer(ids, draftA, submission), true);
    assert.deepEqual(store.draftsOf(draftA), []);
    assert.deepEqual(store.draftsOf(submission).map(draft => draft.id), ids);

    store.releaseOwner(submission);
    assert.equal(store.size(), 0, "release frees exactly the transferred entries");
  });

  it("refuses a duplicated id list and leaves both owners unchanged", () => {
    const store = createByteOwnership({ runtimeTag: "ffffffff" });
    const accepted = acceptText(store, draftA);
    assert.equal(accepted.ok, true);
    if (!accepted.ok) return;
    assert.equal(store.transfer([accepted.id, accepted.id], draftA, submission), false);
    assert.equal(store.draftsOf(draftA).length, 1);
    assert.equal(store.draftsOf(submission).length, 0);
  });
});

describe("byte ownership: dispose", () => {
  it("is inert after dispose", () => {
    const store = createByteOwnership({ runtimeTag: "12345678" });
    assert.equal(acceptText(store, draftA).ok, true);
    store.dispose();
    assert.equal(store.size(), 0);
    assert.deepEqual(store.draftsOf(draftA), []);
    assert.equal(store.acceptClientFile(draftA, { bytes: bytes("x"), fileName: "a.txt" }).ok, false);
    assert.deepEqual(store.resolveDraft(draftA, ["up-12345678-1"]), { ok: false, reason: "unavailable" });
    assert.equal(store.remove(draftA, "up-12345678-1"), false);
    assert.equal(store.transfer(["up-12345678-1"], draftA, submission), false);
    store.releaseOwner(draftA);
    assert.equal(store.size(), 0);
  });
});

describe("byte ownership: module purity", () => {
  it("imports no fs, path, editor or network module", () => {
    for (const specifier of ["node:fs", "fs", "node:path", "path", "vscode", "node:net", "net", "node:http", "http"]) {
      const pattern = new RegExp(`from\\s+["']${specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`);
      assert.equal(pattern.test(SOURCE), false, `byteOwnership imports ${specifier}`);
    }
  });
});

// 55-03 (UP-01): the paste acceptor shares the host store rules and leaves
// drafts/size byte-for-byte equal on every refusal.
const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
  "0000000d4944415478da63fcffff3f0000050002ff9c0f3f0000000049454e44ae426082",
  "hex",
);

const pasteRejections: Array<{
  label: string;
  prepare(store: ReturnType<typeof createByteOwnership>): void;
  input: { bytes: Uint8Array; fileName?: string; declaredMime?: string };
  reason: string;
}> = [
  {
    label: "a pasted image over 8 MiB",
    prepare: () => {},
    input: { bytes: new Uint8Array(8 * 1024 * 1024 + 1) },
    reason: "The pasted image is larger than 8 MB and was not added.",
  },
  {
    label: "a combined total over 20 MiB",
    prepare: store => {
      for (let i = 0; i < 2; i++) {
        const result = store.acceptPastedImage(draftA, { bytes: Buffer.concat([PNG_1X1, new Uint8Array(8 * 1024 * 1024 - PNG_1X1.length)]) });
        assert.equal(result.ok, true);
      }
    },
    input: { bytes: Buffer.concat([PNG_1X1, new Uint8Array(5 * 1024 * 1024 - PNG_1X1.length)]) },
    reason: "Attachments exceed the 20 MB total budget for this chat — the pasted image was not added.",
  },
  {
    label: "the 21st pasted image",
    prepare: store => {
      for (let i = 0; i < 20; i++) {
        assert.equal(store.acceptPastedImage(draftA, { bytes: PNG_1X1 }).ok, true);
      }
    },
    input: { bytes: PNG_1X1 },
    reason: "Only 20 attachments per chat — the pasted image was not added.",
  },
  {
    label: "an svg named .png",
    prepare: () => {},
    input: { bytes: bytes('<svg onload="alert(1)"/>'), fileName: "logo.png" },
    reason: "The pasted content is not a supported image (PNG, JPEG, GIF or WebP) and was not added.",
  },
  {
    label: "text bytes named song.mp3",
    prepare: () => {},
    input: { bytes: bytes("not audio"), fileName: "song.mp3", declaredMime: "audio/mpeg" },
    reason: "The pasted content is not a supported image (PNG, JPEG, GIF or WebP) and was not added.",
  },
];

describe("byte ownership: pasted image rejections leave the store untouched", () => {
  for (const testCase of pasteRejections) {
    it(`refuses ${testCase.label} with the shared reason and no mutation`, () => {
      const store = createByteOwnership({ runtimeTag: "bbb22222" });
      testCase.prepare(store);
      const before = store.draftsOf(draftA);
      const sizeBefore = store.size();
      const result = store.acceptPastedImage(draftA, testCase.input);
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.rejection, testCase.reason);
      assert.deepEqual(store.draftsOf(draftA), before);
      assert.equal(store.size(), sizeBefore);
    });
  }

  it("accepts a valid 1x1 PNG with a host-minted id and the sniffed image fields", () => {
    const store = createByteOwnership({ runtimeTag: "ccc33333" });
    const accepted = store.acceptPastedImage(draftA, { bytes: PNG_1X1 });
    assert.equal(accepted.ok, true);
    if (!accepted.ok) return;
    assert.match(accepted.id, /^up-ccc33333-1$/);
    const draft = store.draftsOf(draftA)[0]!;
    assert.match(draft.name, /^pasted-image-\d+\.png$/);
    assert.equal(draft.size, PNG_1X1.byteLength);
    assert.deepEqual(store.resolveDraft(draftA, [accepted.id]), { ok: true, drafts: [draft] });
  });
});

describe("55-09 runtime tag and claim classification (T-55-26/T-55-27)", () => {
  it("derives a fixed-length, one-way tag from the server runtime id", () => {
    const one = runtimeTagOf("runtime-one");
    assert.match(one, /^[0-9a-f]{8}$/);
    assert.equal(runtimeTagOf("runtime-one"), one, "the derivation is stable");
    assert.notEqual(runtimeTagOf("runtime-two"), one, "a different runtime yields a different tag");
    assert.equal(one.includes("runtime-one"), false, "the runtime id is not recoverable from the tag");
  });

  it("mints ids of the derived tag and classifies foreign tags before ownership", () => {
    const r1 = createByteOwnership({ runtimeTag: runtimeTagOf("runtime-one") });
    const r2 = createByteOwnership({ runtimeTag: runtimeTagOf("runtime-two") });
    const accepted = acceptText(r1, draftA);
    assert.equal(accepted.ok, true);
    if (!accepted.ok) return;
    assert.deepEqual(parseUploadId(accepted.id), { tag: runtimeTagOf("runtime-one"), counter: 1 });

    assert.equal(r1.classifyId(accepted.id), "own");
    assert.equal(r2.classifyId(accepted.id), "old-runtime");
    assert.deepEqual(r2.resolveDraft(draftA, [accepted.id]), { ok: false, reason: "old-runtime" }, "a foreign tag is refused before ownership");
    assert.equal(r2.size(), 0, "classification and refusal mutate nothing");
    assert.equal(r1.size(), 1, "the minting store is untouched");
  });

  it("treats every non-id shape as an unusable claim, never a path", () => {
    const store = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const accepted = acceptText(store, draftA);
    assert.equal(accepted.ok, true);
    if (!accepted.ok) return;
    const shapes = [
      "/etc/passwd",
      "../../secret",
      "up-aaaaaaaa-",
      "up-aaaaaaaa-0",
      "up-aaaaaaaa-01",
      "up-AAAAAAAA-1",
      "up-aaaaaaaa-1/../2",
      `up-aaaaaaaa-1${"0".repeat(120)}`,
      "",
      "deadbeef",
    ];
    for (const id of shapes) {
      assert.equal(parseUploadId(id), undefined, `not an id: ${JSON.stringify(id.slice(0, 24))}`);
      assert.equal(store.classifyId(id), "unusable");
      assert.deepEqual(store.resolveDraft(draftA, [id]), { ok: false, reason: "unavailable" });
    }
    assert.deepEqual(store.resolveDraft(draftA, [accepted.id]), { ok: true, drafts: store.draftsOf(draftA) }, "the store is unchanged");
  });

  it("keeps the old-runtime class distinct from unavailable and pending", () => {
    const store = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const accepted = acceptText(store, draftA);
    assert.equal(accepted.ok, true);
    if (!accepted.ok) return;
    assert.deepEqual(store.resolveDraft(draftB, [accepted.id]), { ok: false, reason: "unavailable" }, "another owner is unavailable, not old-runtime");
    assert.deepEqual(store.resolveDraft(draftA, ["up-aaaaaaaa-9999"]), { ok: false, reason: "unavailable" }, "an unknown id of this tag is unavailable");
    assert.deepEqual(store.resolveDraft(draftA, ["up-aaaaaaaa-1", "up-bbbbbbbb-1"]), { ok: false, reason: "old-runtime" }, "one foreign id refuses the whole send");
  });

  it("refuses a runtime tag that could never appear in a parseable id", () => {
    for (const bad of ["t", "fake", "", "ABCDEF12", "1234567", "123456789"]) {
      assert.throws(() => createByteOwnership({ runtimeTag: bad }), /runtimeTag/, `tag=${JSON.stringify(bad)}`);
    }
  });
});
