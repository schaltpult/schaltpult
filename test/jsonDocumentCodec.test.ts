// Table tests for the shared JSON document codec: every result branch and the
// exact detail text the stores rely on.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJsonDocument, serializeJsonDocument } from "../src/storage/jsonDocumentCodec.js";

describe("jsonDocumentCodec", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  async function root(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "acp-codec-"));
    roots.push(dir);
    return dir;
  }

  async function document(text: string): Promise<string> {
    const dir = await root();
    const path = join(dir, "document.json");
    await writeFile(path, text, "utf8");
    return path;
  }

  it("returns the distinct empty result for ENOENT", async () => {
    const dir = await root();
    assert.deepEqual(await readJsonDocument(join(dir, "missing.json"), { versions: [1] }), { status: "empty" });
  });

  it("maps a directory path to an unreadable result with the store's text", async () => {
    const dir = await root();
    const path = join(dir, "a-directory");
    await mkdir(path);
    const read = await readJsonDocument(path, { versions: [1] });
    assert.equal(read.status, "error");
    if (read.status !== "error") return;
    assert.equal(read.kind, "unreadable");
    assert.ok(read.detail.startsWith(`cannot read ${path}: `), read.detail);
  });

  it("appends the parser message by default", async () => {
    const path = await document("{ not json");
    const read = await readJsonDocument(path, { versions: [1] });
    assert.equal(read.status, "error");
    if (read.status !== "error") return;
    assert.equal(read.kind, "malformed");
    assert.ok(read.detail.startsWith(`malformed JSON in ${path}: `), read.detail);
    assert.notEqual(read.detail, `malformed JSON in ${path}`);
  });

  it("omits the parser message when asked (history)", async () => {
    const path = await document("{ not json");
    const read = await readJsonDocument(path, { versions: [1], includeParserMessage: false });
    assert.deepEqual(read, { status: "error", kind: "malformed", detail: `malformed JSON in ${path}` });
  });

  const rootsTable: Array<[string, string]> = [
    ["array root", "[]"],
    ["null root", "null"],
    ["string root", "\"text\""],
  ];
  for (const [name, text] of rootsTable) {
    it(`rejects a ${name} as not a JSON object`, async () => {
      const path = await document(text);
      assert.deepEqual(await readJsonDocument(path, { versions: [1] }), {
        status: "error",
        kind: "malformed",
        detail: `${path} must be a JSON object`,
      });
    });
  }

  it("rejects a missing version through the same branch", async () => {
    const path = await document(JSON.stringify({ settings: {} }));
    assert.deepEqual(await readJsonDocument(path, { versions: [1], label: "settings" }), {
      status: "error",
      kind: "unsupported-version",
      detail: `unsupported settings version undefined in ${path}`,
    });
  });

  it("rejects a wrong version with the labelled text", async () => {
    const path = await document(JSON.stringify({ version: 3 }));
    assert.deepEqual(await readJsonDocument(path, { versions: [1], label: "settings" }), {
      status: "error",
      kind: "unsupported-version",
      detail: `unsupported settings version 3 in ${path}`,
    });
  });

  it("omits the label for history's version text", async () => {
    const path = await document(JSON.stringify({ version: 2 }));
    assert.deepEqual(await readJsonDocument(path, { versions: [1] }), {
      status: "error",
      kind: "unsupported-version",
      detail: `unsupported version 2 in ${path}`,
    });
  });

  it("accepts every configured version", async () => {
    for (const version of [1, 2]) {
      const path = await document(JSON.stringify({ version, records: [] }));
      assert.deepEqual(await readJsonDocument(path, { versions: [1, 2], label: "configuration" }), {
        status: "ready",
        document: { version, records: [] },
      });
    }
  });

  it("serializes with two-space indentation and one trailing newline", () => {
    assert.equal(
      serializeJsonDocument({ version: 1, records: [] }),
      "{\n  \"version\": 1,\n  \"records\": []\n}\n",
    );
  });
});
