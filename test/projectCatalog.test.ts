// 40-WR-02: a project's application catalog is not frozen to the first
// connection's launched agent definition. The application is constructed once, so the
// catalog port must read the latest provider from any later activation.
//
// 41-01: durable project persistence. The state root is always a temp
// directory — never the developer's home.

import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createProjectRuntimes } from "../src/server/projects.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { resolveStateDir } from "../src/util/stateDir.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { HostAggregateDeps } from "../src/application/chatService.js";
import { noopLog } from "../src/util/log.js";


const first: CatalogEntry = { name: "first", agentDefinition: { command: "first-agent" } };
const second: CatalogEntry = { name: "second", agentDefinition: { command: "second-agent" } };

const hostDeps = (): HostAggregateDeps => { throw new Error("host deps used"); };

const tempState = () => mkdtemp(join(tmpdir(), "acp-catalog-"));
const tempProject = () => mkdtemp(join(tmpdir(), "acp-catalog-project-"));

describe("project catalog provider", () => {
  it("replaces the effective catalog on a later activation", async () => {
    const projects = createProjectRuntimes(createProjectCatalog({ stateDir: await tempState(), log: noopLog }));
    const dir = await realpath(await tempProject());
    const selected = await projects.select(dir);
    assert.equal(selected.ok, true);
    if (!selected.ok) return;
    const runtime = projects.get(selected.projectId)!;
    runtime.consent.grant(second.name, second.agentDefinition);

    const { application } = runtime.activate({ catalog: () => [first], createHostDeps: hostDeps, log: noopLog });
    // A second connection/launcher sees a different effective catalog; the
    // already-constructed application must observe it.
    runtime.activate({ catalog: () => [first, second], createHostDeps: hostDeps, log: noopLog });

    // Reaching the host-deps seam proves the second entry was recognized; a
    // frozen catalog would return `unknown-agent` instead.
    await assert.rejects(application.service.startConversation(second), /host deps used/);
  });
});

describe("forgetting a project that has a runtime", () => {
  async function selected() {
    const catalog = createProjectCatalog({ stateDir: await tempState(), log: noopLog });
    const projects = createProjectRuntimes(catalog);
    const dir = await realpath(await tempProject());
    const outcome = await projects.select(dir);
    assert.ok(outcome.ok);
    return { catalog, projects, dir, projectId: outcome.projectId, runtime: projects.get(outcome.projectId)! };
  }

  it("refuses while a connection, a launch or an application uses it", async () => {
    const t = await selected();
    await rm(t.dir, { recursive: true });
    const inUse = { ok: false, reason: "project-in-use" };
    const release = t.runtime.hold();
    assert.deepEqual(await t.projects.forget(t.projectId), inUse);
    release();
    t.runtime.beginLaunch("first");
    assert.deepEqual(await t.projects.forget(t.projectId), inUse);
    t.runtime.endLaunch("first");
    t.runtime.activate({ catalog: () => [first], createHostDeps: hostDeps, log: noopLog });
    assert.deepEqual(await t.projects.forget(t.projectId), inUse);
    assert.equal(t.projects.get(t.projectId), t.runtime);
  });

  it("gives the runtime to nobody while it goes, and gives it back when the write fails", async () => {
    const t = await selected();
    await rm(t.dir, { recursive: true });
    const { forget } = t.catalog;
    let disposed = 0;
    const { dispose } = t.runtime;
    t.runtime.dispose = () => { disposed += 1; dispose(); };
    let acquired: unknown;
    const during = async (): Promise<void> => {
      assert.equal(t.projects.get(t.projectId), undefined);
      await mkdir(t.dir); // it came back at the worst moment
      acquired = await t.projects.acquire(t.projectId);
    };
    t.catalog.forget = async () => { await during(); return { ok: false, reason: "catalog-write-failed", diagnostic: "" }; };
    assert.deepEqual(await t.projects.forget(t.projectId), { ok: false, reason: "write-failed" });
    assert.deepEqual(acquired, { ok: false, reason: "unknown-project" });
    assert.equal(t.projects.get(t.projectId), t.runtime);
    assert.equal(disposed, 0);

    await rm(t.dir, { recursive: true });
    t.catalog.forget = async id => { await during(); return forget(id); };
    assert.deepEqual(await t.projects.forget(t.projectId), { ok: true });
    assert.deepEqual(acquired, { ok: false, reason: "unknown-project" });
    assert.equal(disposed, 1);
    assert.equal(t.projects.size(), 0);
    const again = await t.projects.select(t.dir);
    assert.ok(again.ok);
    assert.notEqual(again.projectId, t.projectId);
  });
});

describe("project catalog persistence", () => {
  it("a fresh state dir loads ready with zero projects and is not created by the load", async () => {
    const parent = await mkdtemp(join(tmpdir(), "acp-catalog-parent-"));
    const stateDir = join(parent, "state");
    const catalog = createProjectCatalog({ stateDir, log: noopLog });
    const snapshot = await catalog.load();
    assert.equal(snapshot.state, "ready");
    assert.equal(snapshot.state === "ready" ? snapshot.projects.length : -1, 0);
    assert.equal(snapshot.state === "ready" ? snapshot.version : -1, 1);
    assert.deepEqual(snapshot.diagnostics, []);
    await assert.rejects(readdir(stateDir), (error: NodeJS.ErrnoException) => error.code === "ENOENT");
  });

  it("ensureProject writes a versioned record and a second instance reuses the id", async () => {
    const stateDir = await tempState();
    const dir = await realpath(await tempProject());
    const firstCatalog = createProjectCatalog({ stateDir, log: noopLog });
    const ensured = await firstCatalog.ensureProject({ chosenPath: dir, canonicalDir: dir });
    assert.equal(ensured.ok, true);
    if (!ensured.ok) return;
    assert.equal(ensured.created, true);
    assert.match(ensured.record.id, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(ensured.record.displayName, basename(dir));
    assert.equal(ensured.record.canonicalDir, dir);
    assert.equal(ensured.record.createdAt, ensured.record.lastOpenedAt);

    const file = JSON.parse(await readFile(join(stateDir, "projects.json"), "utf8")) as { version: unknown; projects: Array<Record<string, unknown>> };
    assert.equal(file.version, 1);
    assert.equal(file.projects.length, 1);
    assert.equal(file.projects[0].id, ensured.record.id);
    for (const key of ["id", "displayName", "chosenPath", "canonicalDir", "createdAt", "lastOpenedAt"]) {
      assert.equal(typeof file.projects[0][key], "string", `${key} is a string`);
    }

    const secondCatalog = createProjectCatalog({ stateDir, log: noopLog });
    const again = await secondCatalog.ensureProject({ chosenPath: dir, canonicalDir: dir });
    assert.equal(again.ok, true);
    if (!again.ok) return;
    assert.equal(again.created, false);
    assert.equal(again.record.id, ensured.record.id);
    const reloaded = await secondCatalog.load();
    assert.equal(reloaded.state === "ready" ? reloaded.projects.length : -1, 1);
  });

  it("a failed durable write reports write-failed and keeps the previous document", async () => {
    const stateDir = await tempState();
    const catalog = createProjectCatalog({ stateDir, log: noopLog });
    const firstDir = await realpath(await tempProject());
    const first = await catalog.ensureProject({ chosenPath: firstDir, canonicalDir: firstDir });
    assert.equal(first.ok, true);
    const before = await readFile(join(stateDir, "projects.json"), "utf8");
    await chmod(stateDir, 0o500);
    try {
      const secondDir = await realpath(await tempProject());
      const failed = await catalog.ensureProject({ chosenPath: secondDir, canonicalDir: secondDir });
      assert.equal(failed.ok, false);
      if (failed.ok) return;
      assert.equal(failed.reason, "catalog-write-failed");
      assert.ok(failed.diagnostic.length > 0);
      assert.equal(await readFile(join(stateDir, "projects.json"), "utf8"), before);
      const snapshot = await catalog.load();
      assert.equal(snapshot.state === "ready" ? snapshot.projects.length : -1, 1);
    } finally {
      await chmod(stateDir, 0o700);
    }
  });

  it("keeps what a second server saved, and never writes over a file damaged meanwhile", async () => {
    const stateDir = await tempState();
    const file = join(stateDir, "projects.json");
    const [one, two] = [createProjectCatalog({ stateDir, log: noopLog }), createProjectCatalog({ stateDir, log: noopLog })];
    await Promise.all([one.load(), two.load()]);
    const add = (catalog: typeof one, dir: string) => catalog.ensureProject({ chosenPath: dir, canonicalDir: dir });
    const first = await add(one, "/one");
    const second = await add(two, "/two");
    assert.ok(first.ok && second.ok);
    const names = async () => (JSON.parse(await readFile(file, "utf8")) as { projects: { canonicalDir: string }[] }).projects.map(project => project.canonicalDir);
    assert.deepEqual(await names(), ["/one", "/two"]);
    assert.equal((await one.touchOpenedAt(second.record.id)).ok, true);
    assert.equal((await two.forget(first.record.id)).ok, true);
    assert.deepEqual(await one.touchOpenedAt(first.record.id), { ok: false, reason: "not-found" });
    assert.deepEqual(await names(), ["/two"]);

    const damaged = "{ half an edit";
    await writeFile(file, damaged);
    const refused = await add(one, "/three");
    assert.equal(!refused.ok && refused.reason, "catalog-error");
    assert.equal(await readFile(file, "utf8"), damaged);
    const kept = await one.load();
    assert.deepEqual(kept.state === "ready" && kept.projects.map(project => project.canonicalDir), ["/two"], "the known projects still open");
  });

  it("gives a project in use its record back under the same id", async () => {
    const stateDir = await tempState();
    const catalog = createProjectCatalog({ stateDir, log: noopLog });
    const projects = createProjectRuntimes(catalog);
    const dir = await realpath(await tempProject());
    const selected = await projects.select(dir);
    assert.ok(selected.ok);
    await rm(join(stateDir, "projects.json"));
    assert.equal((await catalog.touchOpenedAt(selected.projectId)).ok, false);
    assert.equal((await projects.open(selected.projectId)).ok, false);
    const again = await projects.select(dir);
    assert.equal(again.ok && again.projectId, selected.projectId);
    assert.equal((await projects.open(selected.projectId)).ok, true);
  });

  it("saving never creates an entry inside the selected project directory", async () => {
    const stateDir = await tempState();
    const dir = await realpath(await tempProject());
    await mkdir(join(dir, "src"));
    const before = await readdir(dir);
    const ensured = await createProjectCatalog({ stateDir, log: noopLog }).ensureProject({ chosenPath: dir, canonicalDir: dir });
    assert.equal(ensured.ok, true);
    assert.deepEqual(await readdir(dir), before);
  });
});

describe("state root resolution", () => {
  it("an absolute SCHALTPULT_STATE_DIR wins verbatim", () => {
    assert.deepEqual(resolveStateDir({ SCHALTPULT_STATE_DIR: "/var/lib/acp-state", XDG_STATE_HOME: "/xdg" }), { kind: "ready", stateDir: "/var/lib/acp-state", diagnostics: [] });
  });

  it("a relative SCHALTPULT_STATE_DIR is an explicit error and never resolves against the cwd", () => {
    const result = resolveStateDir({ SCHALTPULT_STATE_DIR: "state-dir" });
    assert.equal(result.kind, "error");
    if (result.kind !== "error") return;
    assert.match(result.detail, /absolute/);
  });

  it("an absolute XDG_STATE_HOME yields schaltpult beneath it", () => {
    assert.deepEqual(resolveStateDir({ XDG_STATE_HOME: "/xdg/state" }), { kind: "ready", stateDir: join("/xdg/state", "schaltpult"), diagnostics: [] });
  });

  it("a relative XDG_STATE_HOME is ignored with a diagnostic and falls through to home", () => {
    const result = resolveStateDir({ XDG_STATE_HOME: "relative/xdg" }, "/home/tester");
    assert.equal(result.kind, "ready");
    if (result.kind !== "ready") return;
    assert.equal(result.stateDir, join("/home/tester", ".local", "state", "schaltpult"));
    assert.equal(result.diagnostics.length, 1);
    assert.match(result.diagnostics[0], /XDG_STATE_HOME/);
  });

  it("an unresolvable root refuses writes and creates nothing", async () => {
    const dir = await realpath(await tempProject());
    const unreadable = resolveStateDir({ SCHALTPULT_STATE_DIR: "relative-state" });
    const catalog = createProjectCatalog({ stateDir: unreadable, log: noopLog });
    const snapshot = await catalog.load();
    assert.equal(snapshot.state, "error");
    assert.equal(snapshot.state === "error" ? snapshot.error.kind : "wrong", "state-dir");
    const ensured = await catalog.ensureProject({ chosenPath: dir, canonicalDir: dir });
    assert.equal(ensured.ok, false);
    if (ensured.ok) return;
    assert.equal(ensured.reason, "catalog-error");
    await assert.rejects(stat(join(process.cwd(), "relative-state")), (error: NodeJS.ErrnoException) => error.code === "ENOENT");
    assert.deepEqual(await readdir(dir), []);
  });
});

describe("catalog failure contract", () => {
  it("malformed JSON is an explicit error and the bytes survive an attempted select", async () => {
    const stateDir = await tempState();
    const file = join(stateDir, "projects.json");
    const payload = "{ this is not json";
    await writeFile(file, payload);
    const dir = await realpath(await tempProject());
    const catalog = createProjectCatalog({ stateDir, log: noopLog });
    const snapshot = await catalog.load();
    assert.equal(snapshot.state, "error");
    assert.equal(snapshot.state === "error" ? snapshot.error.kind : "wrong", "malformed");
    const ensured = await catalog.ensureProject({ chosenPath: dir, canonicalDir: dir });
    assert.equal(ensured.ok, false);
    if (ensured.ok) return;
    assert.equal(ensured.reason, "catalog-error");
    assert.equal(await readFile(file, "utf8"), payload);
  });

  it("version 2 is a distinct unsupported-version error and is never rewritten", async () => {
    const stateDir = await tempState();
    const file = join(stateDir, "projects.json");
    const payload = `${JSON.stringify({ version: 2, projects: [] }, null, 2)}\n`;
    await writeFile(file, payload);
    const dir = await realpath(await tempProject());
    const catalog = createProjectCatalog({ stateDir, log: noopLog });
    const snapshot = await catalog.load();
    assert.equal(snapshot.state, "error");
    assert.equal(snapshot.state === "error" ? snapshot.error.kind : "wrong", "unsupported-version");
    const forgotten = await catalog.forget("whatever");
    assert.equal(forgotten.ok, false);
    if (forgotten.ok) return;
    assert.equal(forgotten.reason, "catalog-error");
    assert.equal(await readFile(file, "utf8"), payload);
  });

  it("salvages a valid sibling record, reports the invalid one, and preserves it on rewrite", async () => {
    const stateDir = await tempState();
    const file = join(stateDir, "projects.json");
    const valid = {
      id: "valid-project-id",
      displayName: "Salvaged",
      chosenPath: "/tmp/salvaged",
      canonicalDir: "/tmp/salvaged",
      createdAt: "2026-01-01T00:00:00.000Z",
      lastOpenedAt: "2026-01-01T00:00:00.000Z",
    };
    const invalid = { id: "", broken: true };
    await writeFile(file, `${JSON.stringify({ version: 1, projects: [invalid, valid] }, null, 2)}\n`);
    const catalog = createProjectCatalog({ stateDir, log: noopLog });
    const snapshot = await catalog.load();
    assert.equal(snapshot.state, "ready");
    if (snapshot.state !== "ready") return;
    assert.deepEqual(snapshot.projects.map(record => record.id), ["valid-project-id"]);
    assert.equal(snapshot.diagnostics.length, 1);
    assert.match(snapshot.diagnostics[0], /#0/);

    const dir = await realpath(await tempProject());
    const ensured = await catalog.ensureProject({ chosenPath: dir, canonicalDir: dir });
    assert.equal(ensured.ok, true);
    const written = JSON.parse(await readFile(file, "utf8")) as { projects: unknown[] };
    assert.equal(written.projects.length, 3);
    assert.deepEqual(written.projects[0], invalid);
  });

  it("ten concurrent ensures of one directory produce one record and one id", async () => {
    const stateDir = await tempState();
    const dir = await realpath(await tempProject());
    const catalog = createProjectCatalog({ stateDir, log: noopLog });
    const results = await Promise.all(Array.from({ length: 10 }, () => catalog.ensureProject({ chosenPath: dir, canonicalDir: dir })));
    const ids = new Set(results.flatMap(result => result.ok ? [result.record.id] : []));
    assert.equal(results.every(result => result.ok), true);
    assert.equal(ids.size, 1);
    assert.equal(results.filter(result => result.ok && result.created).length, 1);
    const written = JSON.parse(await readFile(join(stateDir, "projects.json"), "utf8")) as { projects: unknown[] };
    assert.equal(written.projects.length, 1);
  });
});
