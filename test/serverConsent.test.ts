// 40-09-02: exact consent-tuple identity, project isolation, runtime map edge cases.

import assert from "node:assert";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createProjectConsentStore } from "../src/server/consentStore.js";
import { createProjectRuntimes } from "../src/server/projects.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { parseTrustedIdentity } from "../src/storage/consentIdentity.js";
import { noopLog } from "../src/util/log.js";
import { tempDirs } from "./support/tempDir.js";

const demoAgent = { command: "demo-agent", args: ["--acp"] };
const dirs = tempDirs();
afterEach(() => dirs.cleanup());

const tempCatalog = async () => createProjectCatalog({ stateDir: await dirs.dir("acp-catalog-"), log: noopLog });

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

  it("relative, missing and file paths refuse explicitly", async () => {
    const runtimes = createProjectRuntimes(await tempCatalog());
    const dir = await dirs.dir("acp-runtime-");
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
    const dir = await dirs.dir("acp-runtime-");
    const selected = await runtimes.select(dir);
    assert.ok(selected.ok);
    await rm(dir, { recursive: true });
    if (!selected.ok) return;
    assert.strictEqual(runtimes.canonicalOf(selected.projectId), selected.canonicalDir);
    assert.strictEqual(runtimes.get(selected.projectId)!.lifecycle(), "selected");
  });
});
