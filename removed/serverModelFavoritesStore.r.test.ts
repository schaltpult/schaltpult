// Extracted from ./serverModelFavoritesStore.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 50-02: the server-only per-project model favorites store. Every state root is
// a temp directory — never the developer's home. Task 1 covers the durable
// round-trip; Task 2 the defensive read policy; Task 3 the mutation path.

import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModelFavoritesStore, type ModelFavoritesState } from "../src/server/modelFavoritesStore.js";

const documentPath = (stateDir: string): string => join(stateDir, "model-favorites.json");

async function tempStateRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), "acp-favorites-state-"));
}

async function writeDocument(stateDir: string, payload: string): Promise<void> {
  await writeFile(documentPath(stateDir), payload, "utf8");
}

function errorKind(state: ModelFavoritesState): string {
  assert.equal(state.state, "error");
  return state.state === "error" ? state.error.kind : "";
}

describe("server model favorites store — defensive reads", () => {

  it("a parent path that is a regular file (ENOTDIR) is unreadable and every mutation refuses", async () => {
    const root = await tempStateRoot();
    const blocked = join(root, "blocked");
    await writeFile(blocked, "not a directory", "utf8");
    const store = createModelFavoritesStore({ stateDir: blocked, log: () => {} });

    await store.load();

    assert.equal(errorKind(store.state()), "unreadable");
    const attempted = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });
    assert.equal(attempted.ok ? "" : attempted.reason, "write-failed");
    assert.equal(await readFile(blocked, "utf8"), "not a directory");
  });

  it("an EACCES read (mode 000) refuses the mutation and leaves the document byte-identical", async function () {
    // Root ignores the mode bits, so the fault cannot be produced.
    if (process.getuid?.() === 0) this.skip();
    const stateDir = await tempStateRoot();
    const store = createModelFavoritesStore({ stateDir, log: () => {} });
    await store.load();
    await store.set({ projectId: "pA", agentName: "smoke", configId: "model", value: "m2", favorite: true });
    await store.set({ projectId: "pB", agentName: "smoke", configId: "model", value: "m9", favorite: true });
    const path = documentPath(stateDir);
    const before = await readFile(path, "utf8");
    await chmod(path, 0o000);
    try {
      const refused = await store.set({ projectId: "pA", agentName: "smoke", configId: "model", value: "m2", favorite: false });
      assert.equal(refused.ok, false);
      assert.equal(refused.ok ? "" : refused.reason, "write-failed", "an unreadable path is a write fault");
      assert.equal(errorKind(store.state()), "unreadable");
      assert.deepEqual(store.forAgent("pA", "smoke"), { model: ["m2"] }, "the last projection stays answerable");
    } finally {
      await chmod(path, 0o600);
    }
    assert.equal(await readFile(path, "utf8"), before, "the unreadable document is never overwritten");
  });
});

describe("server model favorites store — mutation semantics", () => {

  it("a write rejection under a healthy read keeps memory unchanged", async function () {
    // Root ignores directory mode bits, so 0o500 would not reject the write.
    if (process.getuid?.() === 0) this.skip();
    const stateDir = await tempStateRoot();
    const store = createModelFavoritesStore({ stateDir, log: () => {} });
    await store.load();
    await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });
    const before = await readFile(documentPath(stateDir), "utf8");
    await chmod(stateDir, 0o500);
    try {
      const failed = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m3", favorite: true });
      assert.equal(failed.ok, false, "the unwritable directory rejects the write");
      assert.equal(failed.ok ? "" : failed.reason, "write-failed", "a healthy read plus a rejected write is write-failed");
      assert.ok(failed.ok || (failed.diagnostic ?? "").length > 0, "the rejection carries a filesystem diagnostic");
      assert.deepEqual(store.forAgent("p1", "smoke"), { model: ["m2"] });
      assert.deepEqual(store.state(), { state: "ready" }, "a readable document keeps its ready state");
      assert.equal(await readFile(documentPath(stateDir), "utf8"), before);
    } finally {
      await chmod(stateDir, 0o700);
    }
    const recovered = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m3", favorite: true });
    assert.deepEqual(recovered, { ok: true });
  });

  it("never reports ready after a load error", async () => {
    const stateDir = await tempStateRoot();
    const original = `${JSON.stringify({ version: 2, records: [] }, null, 2)}\n`;
    await writeDocument(stateDir, original);
    const store = createModelFavoritesStore({ stateDir, log: () => {} });
    await store.load();

    await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });

    assert.equal(errorKind(store.state()), "unsupported-version");
    assert.equal(await readFile(documentPath(stateDir), "utf8"), original);
  });
});
