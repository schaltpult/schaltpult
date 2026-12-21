// 50-02: the server-only per-project model favorites store. Every state root is
// a temp directory — never the developer's home. Task 1 covers the durable
// round-trip; Task 2 the defensive read policy; Task 3 the mutation path.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModelFavoritesStore, type ModelFavoritesState } from "../src/server/modelFavoritesStore.js";
import { getOwnValue } from "../src/storage/dictionary.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

const documentPath = (stateDir: string): string => join(stateDir, "model-favorites.json");

async function tempStateRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), "acp-favorites-state-"));
}

async function readDocument(stateDir: string): Promise<unknown> {
  return JSON.parse(await readFile(documentPath(stateDir), "utf8"));
}

async function writeDocument(stateDir: string, payload: string): Promise<void> {
  await writeFile(documentPath(stateDir), payload, "utf8");
}

function errorKind(state: ModelFavoritesState): string {
  assert.equal(state.state, "error");
  return state.state === "error" ? state.error.kind : "";
}

describe("server model favorites store — durable round-trip", () => {
  it("loads an empty state root as ready and creates nothing", async () => {
    const stateDir = await tempStateRoot();
    const store = createModelFavoritesStore({ stateDir, log: noopLog });

    await store.load();

    assert.deepEqual(store.state(), { state: "ready" });
    assert.deepEqual(store.forAgent("p1", "smoke"), {});
    assert.deepEqual(await readdir(stateDir), [], "a read never creates the document");
  });

  it("writes the locked envelope, leaves no temp sibling and a fresh instance reads it back", async () => {
    const stateDir = await tempStateRoot();
    const store = createModelFavoritesStore({ stateDir, log: noopLog });
    await store.load();

    const saved = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });

    assert.deepEqual(saved, { ok: true });
    assert.deepEqual(await readDocument(stateDir), {
      version: 1,
      records: [{ projectId: "p1", agents: { smoke: { model: ["m2"] } } }],
    });
    assert.deepEqual(await readdir(stateDir), ["model-favorites.json"], "the atomic temp file is gone");

    const reopened = createModelFavoritesStore({ stateDir, log: noopLog });
    await reopened.load();
    assert.deepEqual(reopened.state(), { state: "ready" });
    assert.deepEqual(reopened.forAgent("p1", "smoke"), { model: ["m2"] });
    assert.deepEqual(reopened.forAgent("p2", "smoke"), {}, "another project sees nothing");
  });

  it("removing the last value clears the config, agent and record keys", async () => {
    const stateDir = await tempStateRoot();
    const store = createModelFavoritesStore({ stateDir, log: noopLog });
    await store.load();
    await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });

    const removed = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: false });

    assert.deepEqual(removed, { ok: true });
    assert.deepEqual(await readDocument(stateDir), { version: 1, records: [] });
    assert.deepEqual(store.forAgent("p1", "smoke"), {});
    assert.deepEqual(await readdir(stateDir), ["model-favorites.json"]);
  });

  it("keeps favorites per project and per agent", async () => {
    const stateDir = await tempStateRoot();
    const store = createModelFavoritesStore({ stateDir, log: noopLog });
    await store.load();

    await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });
    await store.set({ projectId: "p2", agentName: "smoke", configId: "model", value: "m3", favorite: true });
    await store.set({ projectId: "p1", agentName: "other", configId: "model", value: "m4", favorite: true });

    assert.deepEqual(store.forAgent("p1", "smoke"), { model: ["m2"] });
    assert.deepEqual(store.forAgent("p2", "smoke"), { model: ["m3"] });
    assert.deepEqual(store.forAgent("p1", "other"), { model: ["m4"] });
    assert.deepEqual(await readDocument(stateDir), {
      version: 1,
      records: [
        { projectId: "p1", agents: { smoke: { model: ["m2"] }, other: { model: ["m4"] } } },
        { projectId: "p2", agents: { smoke: { model: ["m3"] } } },
      ],
    });
  });
});

describe("server model favorites store — defensive reads", () => {
  it("a future-version document is an explicit error: nothing is read, written or created", async () => {
    const stateDir = await tempStateRoot();
    const original = `${JSON.stringify({ version: 2, records: [] }, null, 2)}\n`;
    await writeDocument(stateDir, original);
    const store = createModelFavoritesStore({ stateDir, log: noopLog });

    await store.load();

    assert.equal(errorKind(store.state()), "unsupported-version");
    assert.deepEqual(store.forAgent("p1", "smoke"), {});
    const refused = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });
    assert.deepEqual(refused.ok, false);
    assert.equal(refused.ok ? "" : refused.reason, "config-error");
    assert.equal(await readFile(documentPath(stateDir), "utf8"), original, "byte-identical");
  });

  it("invalid JSON and a non-envelope body are explicit malformed errors with no write", async () => {
    for (const original of ["{ not json", JSON.stringify([1, 2, 3]), JSON.stringify({ version: 1, records: {} })]) {
      const stateDir = await tempStateRoot();
      await writeDocument(stateDir, original);
      const store = createModelFavoritesStore({ stateDir, log: noopLog });

      await store.load();

      assert.equal(errorKind(store.state()), "malformed", original);
      const refused = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });
      assert.equal(refused.ok ? "" : refused.reason, "config-error", original);
      assert.equal(await readFile(documentPath(stateDir), "utf8"), original, "byte-identical");
    }
  });

  it("a document path that is a directory is unreadable and every mutation refuses with write-failed", async () => {
    const stateDir = await tempStateRoot();
    const path = documentPath(stateDir);
    await mkdir(path);
    const store = createModelFavoritesStore({ stateDir, log: noopLog });

    await store.load();

    assert.equal(errorKind(store.state()), "unreadable");
    assert.deepEqual(store.forAgent("p1", "smoke"), {});
    const attempted = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });
    assert.deepEqual(attempted.ok, false);
    assert.equal(attempted.ok ? "" : attempted.reason, "write-failed", "the matrix's row 2 is write-failed, not config-error");
    assert.equal((await stat(path)).isDirectory(), true);
    assert.deepEqual(await readdir(stateDir), ["model-favorites.json"], "nothing was created beside the faulting path");
    assert.equal(errorKind(store.state()), "unreadable", "a failed write never reports ready");
  });

  it("a relative state root is an explicit state-dir error and every mutation refuses", async () => {
    const store = createModelFavoritesStore({ stateDir: "relative/state", log: noopLog });

    await store.load();

    assert.equal(errorKind(store.state()), "state-dir");
    const refused = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });
    assert.equal(refused.ok ? "" : refused.reason, "config-error");
    assert.deepEqual(store.forAgent("p1", "smoke"), {});
  });

  it("keeps every readable sibling and re-emits malformed raw entries verbatim through the next write", async () => {
    const stateDir = await tempStateRoot();
    const logs: string[] = [];
    const original = {
      version: 1,
      records: [
        { agents: { smoke: { model: ["lost"] } } },
        { projectId: "p1", agents: { smoke: { model: ["m2"] } } },
        { projectId: "p2", agents: "not-an-object" },
        { projectId: "p3", agents: { smoke: { model: ["ok", 42], other: ["x"] } } },
      ],
    };
    await writeDocument(stateDir, `${JSON.stringify(original, null, 2)}\n`);
    const store = createModelFavoritesStore({ stateDir, log: collectLog(line => logs.push(line)) });

    await store.load();

    assert.deepEqual(store.forAgent("p1", "smoke"), { model: ["m2"] }, "the valid record survives");
    assert.deepEqual(store.forAgent("p3", "smoke"), { other: ["x"] }, "the valid config sibling survives");
    assert.deepEqual(store.forAgent("p2", "smoke"), {}, "a malformed agent map is skipped only in the projection");
    assert.ok(logs.some(line => /record #0 .*skipped in projection/.test(line)), `a record diagnostic: ${logs.join(" | ")}`);
    assert.ok(logs.some(line => /record #2 .*skipped in projection/.test(line)), `an agent diagnostic: ${logs.join(" | ")}`);

    const saved = await store.set({ projectId: "p4", agentName: "smoke", configId: "model", value: "m4", favorite: true });

    assert.deepEqual(saved, { ok: true });
    const after = await readDocument(stateDir) as { records: unknown[] };
    assert.deepEqual(after.records[0], original.records[0], "an unparseable record survives verbatim");
    assert.deepEqual(after.records[1], original.records[1]);
    assert.deepEqual(after.records[2], original.records[2], "a malformed agent map survives verbatim");
    assert.deepEqual(after.records[3], original.records[3], "a malformed config array survives next to its valid sibling");
    assert.deepEqual(after.records[4], { projectId: "p4", agents: { smoke: { model: ["m4"] } } });

    const diagnosticCount = logs.filter(line => /skipped in projection/.test(line)).length;
    await store.set({ projectId: "p4", agentName: "smoke", configId: "model", value: "m5", favorite: true });
    assert.equal(
      logs.filter(line => /skipped in projection/.test(line)).length,
      diagnosticCount,
      "diagnostics are logged once, never on every read",
    );
  });

  it("preserves unknown top-level keys and malformed nested entries through a write", async () => {
    const stateDir = await tempStateRoot();
    const original = {
      version: 1,
      records: [{ projectId: "p1", agents: { smoke: { model: ["m2"], broken: ["ok", 42] } } }],
      owner: { label: "hand edit" },
      schemaHint: "future",
    };
    await writeDocument(stateDir, `${JSON.stringify(original, null, 2)}\n`);
    const store = createModelFavoritesStore({ stateDir, log: noopLog });
    await store.load();

    const saved = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m3", favorite: true });

    assert.deepEqual(saved, { ok: true });
    const after = await readDocument(stateDir) as {
      version: unknown;
      records: { agents: { smoke: Record<string, unknown> } }[];
      owner: unknown;
      schemaHint: unknown;
    };
    assert.equal(after.version, 1);
    assert.deepEqual(after.owner, { label: "hand edit" }, "an unknown top-level key survives");
    assert.equal(after.schemaHint, "future", "the whole extra value is re-emitted");
    assert.deepEqual(after.records[0].agents.smoke.broken, ["ok", 42], "the malformed nested entry survives verbatim");
    assert.deepEqual(after.records[0].agents.smoke.model, ["m2", "m3"]);
  });

  it("round-trips prototype-named project, agent and config keys without touching Object.prototype", async () => {
    const stateDir = await tempStateRoot();
    const prototypes = Object.getOwnPropertyNames(Object.prototype).sort();
    const original = '{"version":1,"records":[{"projectId":"__proto__","agents":{"constructor":{"__proto__":["m2"]}}}]}';
    await writeDocument(stateDir, original);
    const store = createModelFavoritesStore({ stateDir, log: noopLog });

    await store.load();

    const read = store.forAgent("__proto__", "constructor");
    assert.deepEqual(getOwnValue(read, "__proto__"), ["m2"], "a prototype-named config id is ordinary data");

    const saved = await store.set({ projectId: "__proto__", agentName: "constructor", configId: "__proto__", value: "m3", favorite: true });

    assert.deepEqual(saved, { ok: true });
    const after = await readDocument(stateDir) as { records: Record<string, unknown>[] };
    assert.equal(getOwnValue(after.records[0], "projectId"), "__proto__");
    const agents = getOwnValue(after.records[0], "agents") as Record<string, unknown>;
    const configs = getOwnValue(agents, "constructor") as Record<string, unknown>;
    assert.deepEqual(getOwnValue(configs, "__proto__"), ["m2", "m3"]);
    assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), prototypes);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it("projects duplicate values once and duplicate project records first-wins, keeping the rest raw", async () => {
    const stateDir = await tempStateRoot();
    const original = {
      version: 1,
      records: [
        { projectId: "p1", agents: { smoke: { model: ["m2", "m2", "m3"] } } },
        { projectId: "p1", agents: { smoke: { model: ["second"] } } },
      ],
    };
    await writeDocument(stateDir, `${JSON.stringify(original, null, 2)}\n`);
    const store = createModelFavoritesStore({ stateDir, log: noopLog });

    await store.load();

    assert.deepEqual(store.forAgent("p1", "smoke"), { model: ["m2", "m3"] }, "duplicate values project once");

    const saved = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m4", favorite: true });

    assert.deepEqual(saved, { ok: true });
    const after = await readDocument(stateDir) as { records: { projectId: string; agents: { smoke: { model: string[] } } }[] };
    assert.deepEqual(after.records[0].agents.smoke.model, ["m2", "m3", "m4"]);
    assert.deepEqual(after.records[1], original.records[1], "the duplicate record is preserved raw");
  });
});

describe("server model favorites store — mutation semantics", () => {
  it("two concurrent writes for one project both land", async () => {
    const stateDir = await tempStateRoot();
    const store = createModelFavoritesStore({ stateDir, log: noopLog });
    await store.load();

    const [first, second] = await Promise.all([
      store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true }),
      store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m3", favorite: true }),
    ]);

    assert.deepEqual([first, second], [{ ok: true }, { ok: true }]);
    assert.deepEqual(store.forAgent("p1", "smoke"), { model: ["m2", "m3"] });
    assert.deepEqual(await readDocument(stateDir), {
      version: 1,
      records: [{ projectId: "p1", agents: { smoke: { model: ["m2", "m3"] } } }],
    });
  });

  it("flush resolves only after the queued write is durable", async () => {
    const stateDir = await tempStateRoot();
    const store = createModelFavoritesStore({ stateDir, log: noopLog });
    await store.load();

    void store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });
    await store.flush();

    assert.deepEqual(await readDocument(stateDir), {
      version: 1,
      records: [{ projectId: "p1", agents: { smoke: { model: ["m2"] } } }],
    });
  });

  it("preserves a hand edit made between two writes", async () => {
    const stateDir = await tempStateRoot();
    const store = createModelFavoritesStore({ stateDir, log: noopLog });
    await store.load();
    await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });

    const handEdited = {
      version: 1,
      records: [{ projectId: "p1", agents: { smoke: { model: ["m2"], thought: ["manual"] } } }],
    };
    await writeDocument(stateDir, `${JSON.stringify(handEdited, null, 2)}\n`);

    const saved = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m3", favorite: true });

    assert.deepEqual(saved, { ok: true });
    const after = await readDocument(stateDir) as { records: { agents: { smoke: Record<string, string[]> } }[] };
    assert.deepEqual(after.records[0].agents.smoke.thought, ["manual"], "the untouched config survives");
    assert.deepEqual(after.records[0].agents.smoke.model, ["m2", "m3"]);
  });

  it("an identical explicit state writes nothing", async () => {
    const stateDir = await tempStateRoot();
    const store = createModelFavoritesStore({ stateDir, log: noopLog });
    await store.load();
    await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });
    const before = await readFile(documentPath(stateDir), "utf8");

    const addAgain = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });
    const removeAbsent = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m9", favorite: false });

    assert.deepEqual(addAgain, { ok: true });
    assert.deepEqual(removeAbsent, { ok: true });
    assert.equal(await readFile(documentPath(stateDir), "utf8"), before, "identical state is a byte-identical no-op");
  });

  it("a failed durable write reports write-failed, keeps the previous value and recovers", async () => {
    const stateDir = await tempStateRoot();
    const store = createModelFavoritesStore({ stateDir, log: noopLog });
    await store.load();
    await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m2", favorite: true });
    const healthy = await readFile(documentPath(stateDir), "utf8");

    await rm(documentPath(stateDir));
    await mkdir(documentPath(stateDir));

    const failed = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m3", favorite: true });

    assert.deepEqual(failed.ok, false);
    assert.equal(failed.ok ? "" : failed.reason, "write-failed");
    assert.deepEqual(store.forAgent("p1", "smoke"), { model: ["m2"] }, "the unwritten value is never reported");

    await rm(documentPath(stateDir), { recursive: true });
    await writeDocument(stateDir, healthy);
    const recovered = await store.set({ projectId: "p1", agentName: "smoke", configId: "model", value: "m3", favorite: true });

    assert.deepEqual(recovered, { ok: true });
    assert.deepEqual(store.forAgent("p1", "smoke"), { model: ["m2", "m3"] }, "a later write still works");
  });
});
