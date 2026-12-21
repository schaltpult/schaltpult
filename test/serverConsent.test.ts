// 40-09-02: exact consent-tuple identity, project isolation, runtime map edge cases.

import assert from "node:assert";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectConsentStore } from "../src/server/consentStore.js";
import { createProjectRuntimes } from "../src/server/projects.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { parseTrustedIdentity } from "../src/storage/consentIdentity.js";
import { noopLog } from "../src/util/log.js";

const demoAgent = { command: "demo-agent", args: ["--acp"] };
const tempCatalog = async () => createProjectCatalog({ stateDir: await mkdtemp(join(tmpdir(), "acp-catalog-")), log: noopLog });

describe("createProjectConsentStore", () => {
  it("grants the exact tuple; changed name, command or args needs a new grant", () => {
    const store = createProjectConsentStore();
    store.grant("demo-agent", demoAgent);
    assert.strictEqual(store.has("demo-agent", demoAgent), true);
    assert.strictEqual(store.has("other", demoAgent), false);
    assert.strictEqual(store.has("demo-agent", { command: "demo-agent", args: ["--other"] }), false);
    assert.strictEqual(store.has("demo-agent", { command: "other", args: ["--acp"] }), false);
    assert.strictEqual(store.has("demo-agent", { command: "demo-agent", args: [...demoAgent.args, "extra"] }), false);
  });

  it("env changes require a new grant; key order and undefined/{} do not; values never appear", () => {
    const secret = "in-memory-secret-value";
    const base = { command: "demo-agent", args: ["--acp"] };
    const store = createProjectConsentStore();
    store.grant("demo-agent", { ...base, env: { LANG: "C", SECRET: secret } });
    assert.strictEqual(store.has("demo-agent", { ...base, env: { SECRET: secret, LANG: "C" } }), true, "key order does not matter");
    assert.strictEqual(store.has("demo-agent", base), false, "removing env needs consent");
    assert.strictEqual(store.has("demo-agent", { ...base, env: { LANG: "C", SECRET: secret, NEW: "1" } }), false, "adding env needs consent");
    assert.strictEqual(store.has("demo-agent", { ...base, env: { LANG: "C", SECRET: `${secret}-changed` } }), false, "changing a value needs consent");
    const encoded = store.grants().join("\n");
    assert.ok(encoded.includes("LANG"));
    assert.ok(!encoded.includes(secret));
    const empty = createProjectConsentStore();
    empty.grant("demo-agent", base);
    assert.strictEqual(empty.has("demo-agent", { ...base, env: {} }), true, "undefined env and {} are the same definition");
  });

  it("omitted args and empty argv are the same agent definition", () => {
    const store = createProjectConsentStore();
    store.grant("bare", { command: "cmd" });
    assert.strictEqual(store.has("bare", { command: "cmd", args: [] }), true);
    assert.strictEqual(store.has("bare", { command: "cmd", args: [""] }), false);
  });

  it("Unicode argv is exact — decomposed and precomposed are different identities", () => {
    const store = createProjectConsentStore();
    store.grant("u", { command: "cmd", args: ["e\u0301"] });
    assert.strictEqual(store.has("u", { command: "cmd", args: ["e\u0301"] }), true);
    assert.strictEqual(store.has("u", { command: "cmd", args: ["é"] }), false);
  });

  it("two in-memory stores never share a grant (durable restart is covered by consentFile)", () => {
    const a = createProjectConsentStore();
    const b = createProjectConsentStore();
    a.grant("demo-agent", demoAgent);
    assert.strictEqual(a.has("demo-agent", demoAgent), true);
    assert.strictEqual(b.has("demo-agent", demoAgent), false);
    // The default store is memory-only: a fresh instance starts empty. Durable
    // restart behaviour is proven over consent.json in serverConsentFile.
    assert.strictEqual(createProjectConsentStore().has("demo-agent", demoAgent), false);
  });

  it("revoke removes exactly one tuple and unrelated grants survive", () => {
    const store = createProjectConsentStore();
    store.grant("demo-agent", demoAgent);
    store.grant("demo-agent", { command: "demo-agent", args: ["--other"] });
    store.grant("other", demoAgent);
    store.revoke("demo-agent", demoAgent);
    assert.strictEqual(store.has("demo-agent", demoAgent), false);
    assert.strictEqual(store.has("demo-agent", { command: "demo-agent", args: ["--other"] }), true);
    assert.strictEqual(store.has("other", demoAgent), true);
    // Re-adding after revoke requires a fresh grant.
    store.grant("demo-agent", demoAgent);
    assert.strictEqual(store.has("demo-agent", demoAgent), true);
  });

  it("untrusted identities confer no trust and never mutate grants", () => {
    const legacy = "demo-agent:demo-agent:[\"--acp\"]";
    assert.strictEqual(parseTrustedIdentity(legacy), null);
    assert.strictEqual(parseTrustedIdentity(null), null);
    assert.strictEqual(parseTrustedIdentity(JSON.stringify({ v: 1, agent: "demo-agent", command: "demo-agent", args: ["--acp"] })), null);
    assert.strictEqual(parseTrustedIdentity(JSON.stringify({ v: 2, agent: "a", command: "c", args: [] })), null);
    const store = createProjectConsentStore();
    store.grant("demo-agent", demoAgent);
    const before = store.grants();
    assert.strictEqual(store.has("demo-agent", demoAgent), true);
    assert.deepStrictEqual(store.grants(), before);
  });
});

describe("createProjectRuntimes", () => {
  it("canonical aliases deduplicate to one runtime with one consent store", async () => {
    const runtimes = createProjectRuntimes(await tempCatalog());
    const dir = await mkdtemp(join(tmpdir(), "acp-runtime-"));
    const first = await runtimes.select(join(dir, "inner", ".."));
    const alias = await runtimes.select(await (await import("node:fs/promises")).realpath(dir));
    assert.strictEqual(first.ok && alias.ok, true);
    if (!first.ok || !alias.ok) return;
    assert.strictEqual(first.projectId, alias.projectId);
    assert.strictEqual(alias.existed, true);
    assert.strictEqual(runtimes.size(), 1);
    const runtime = runtimes.get(first.projectId)!;
    runtime.consent.grant("demo-agent", demoAgent);
    assert.strictEqual(runtime.consent.has("demo-agent", demoAgent), true);
    assert.strictEqual(runtimes.get(first.projectId)!.consent.has("other", demoAgent), false);
  });

  it("relative, missing and file paths refuse explicitly", async () => {
    const runtimes = createProjectRuntimes(await tempCatalog());
    const dir = await mkdtemp(join(tmpdir(), "acp-runtime-"));
    const file = join(dir, "file.txt");
    await writeFile(file, "x");
    assert.deepStrictEqual(await runtimes.select("relative/path"), { ok: false, reason: "not-absolute" });
    assert.deepStrictEqual(await runtimes.select(""), { ok: false, reason: "not-absolute" });
    assert.deepStrictEqual(await runtimes.select(join(dir, "missing")), { ok: false, reason: "not-found" });
    assert.deepStrictEqual(await runtimes.select(file), { ok: false, reason: "not-directory" });
    assert.strictEqual(runtimes.size(), 0);
  });

  it("the captured canonical cwd stays fixed under an existing runtime", async () => {
    const runtimes = createProjectRuntimes(await tempCatalog());
    const dir = await mkdtemp(join(tmpdir(), "acp-runtime-"));
    const selected = await runtimes.select(dir);
    assert.ok(selected.ok);
    await rm(dir, { recursive: true });
    if (!selected.ok) return;
    assert.strictEqual(runtimes.canonicalOf(selected.projectId), selected.canonicalDir);
    assert.strictEqual(runtimes.get(selected.projectId)!.lifecycle(), "selected");
  });

  it("coalesces concurrent selections of one canonical directory into one runtime", async () => {
    const runtimes = createProjectRuntimes(await tempCatalog());
    const dir = await mkdtemp(join(tmpdir(), "acp-runtime-"));
    const results = await Promise.all([
      runtimes.select(dir),
      runtimes.select(dir),
      runtimes.select(join(dir, ".")),
      runtimes.select(dir),
    ]);
    assert.strictEqual(runtimes.size(), 1);
    const ids = new Set(results.map(result => result.ok ? result.projectId : `refused:${result.reason}`));
    assert.strictEqual(ids.size, 1);
    const [projectId] = [...ids];
    assert.strictEqual(runtimes.get(projectId)?.projectId, projectId);
    assert.strictEqual(runtimes.get(projectId)?.lifecycle(), "selected");
  });

  it("open reuses the persisted id and never mints a second runtime", async () => {
    const runtimes = createProjectRuntimes(await tempCatalog());
    const dir = await mkdtemp(join(tmpdir(), "acp-runtime-"));
    const selected = await runtimes.select(dir);
    assert.ok(selected.ok);
    if (!selected.ok) return;
    const opened = await runtimes.open(selected.projectId);
    assert.ok(opened.ok);
    if (!opened.ok) return;
    assert.strictEqual(opened.record.id, selected.projectId);
    assert.strictEqual(opened.persisted, true);
    assert.strictEqual(runtimes.size(), 1);
    assert.strictEqual(runtimes.get(selected.projectId)?.canonicalDir, selected.canonicalDir);
    // Keyed by the persisted id: the minted runtime is reachable only by it.
    assert.strictEqual(runtimes.get(opened.record.id)?.projectId, selected.projectId);
  });
});
