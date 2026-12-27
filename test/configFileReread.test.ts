// Edits of agents.json and settings.json by hand while the server runs: they
// count at once, a broken file leaves the last good version in use, and a
// client's own save is not announced a second time.

import assert from "node:assert/strict";
import { mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentDefinitionFile } from "../src/server/config.js";
import type { ProjectEvent } from "../src/server/projectEvents.js";
import { startStandalone } from "../src/server/server.js";
import { createSettingsStore } from "../src/server/settingsStore.js";
import { noopLog } from "../src/util/log.js";
import { delay } from "./support/ticks.js";

const temporary = (name: string) => mkdtemp(join(tmpdir(), `acp-reread-${name}-`));
const write = (path: string, value: unknown) => writeFile(path, typeof value === "string" ? value : JSON.stringify(value));

async function until<T>(read: () => T | undefined, label: string): Promise<T> {
  for (const end = Date.now() + 8_000; Date.now() < end; await delay(20)) {
    const value = read();
    if (value !== undefined) return value;
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe("agents.json read again after an edit by hand", () => {
  async function file(content: unknown) {
    const path = join(await temporary("agents"), "agents.json");
    if (content !== undefined) await write(path, content);
    const store = createAgentDefinitionFile({ path, log: noopLog });
    await store.load();
    return { path, store };
  }

  it("names what was added, changed and removed, once", async () => {
    const { path, store } = await file({ a: { command: "a" }, b: { command: "b" }, c: { command: "c" } });
    await write(path, { a: { command: "a", protocol: "v2" }, c: { command: "c" }, d: { command: "d" } });
    assert.deepEqual((await store.reread()).changed.sort(), ["a", "b", "d"]);
    assert.equal(store.current().a!.protocol, "v2");
    assert.equal(store.current().b, undefined);
    assert.deepEqual(await store.reread(), { changed: [] });
  });

  it("keeps the last good definitions while the file is broken, and refuses to write it", async () => {
    const { path, store } = await file({ a: { command: "a" } });
    await write(path, "{ \"a\": ");
    const broken = await store.reread();
    assert.deepEqual(broken.changed, []);
    assert.match(broken.problems![0]!, /malformed JSON/);
    assert.deepEqual({ ...store.current() }, { a: { command: "a" } });
    assert.equal((await store.load()).state, "error");
    assert.equal((await store.saveAgentDefinition({ name: "x", agentDefinition: { command: "x" }, expectedRevision: null })).ok, false);
    assert.deepEqual({ ...store.current() }, { a: { command: "a" } }, "a refused save changes nothing either");
    assert.equal(await readFile(path, "utf8"), "{ \"a\": ");
    await write(path, { a: { command: "a2" } });
    assert.deepEqual(await store.reread(), { changed: ["a"], problems: [] });
  });

  it("does not announce a client's save again, but does announce an edit the save picked up", async () => {
    const { path, store } = await file(undefined);
    assert.equal((await store.saveAgentDefinition({ name: "a", agentDefinition: { command: "a" }, expectedRevision: null })).ok, true);
    assert.deepEqual(await store.reread(), { changed: [] });
    await write(path, { a: { command: "a" }, hand: { command: "h" } });
    assert.equal((await store.saveAgentDefinition({ name: "b", agentDefinition: { command: "b" }, expectedRevision: null })).ok, true);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(path, "utf8")) as object), ["a", "hand", "b"]);
    assert.deepEqual(await store.reread(), { changed: ["hand"] });
  });
});

describe("settings.json read again after an edit by hand", () => {
  it("names the changed keys and keeps the last good values while the file is broken", async () => {
    const configDir = await temporary("settings");
    const path = join(configDir, "settings.json");
    await write(path, { version: 1, settings: { inactivityWarningSeconds: 5 } });
    const store = createSettingsStore({ configDir, log: noopLog });
    await store.load();
    await write(path, "{");
    const broken = await store.reread();
    assert.deepEqual([broken.changed, broken.problems?.length], [[], 1]);
    assert.deepEqual({ ...store.current() }, { inactivityWarningSeconds: 5 });
    await write(path, { version: 1, settings: { inactivityWarningSeconds: 9, busySendMode: "sendNow" } });
    assert.deepEqual(await store.reread(), { changed: ["inactivityWarningSeconds", "busySendMode"], problems: [] });
  });
});

describe("a running server", () => {
  it("uses an edit of either file without a restart, also behind a symbolic link", async function () {
    this.timeout(30_000);
    const configDir = await temporary("config");
    const dotfiles = await temporary("dotfiles");
    const real = join(dotfiles, "agents.json");
    const configPath = join(configDir, "agents.json");
    await write(real, { a: { command: "a" } });
    await symlink(real, configPath);
    const runtime = await startStandalone({ port: 0, config: { kind: "path", path: configPath }, stateDir: await temporary("state") });
    const { server } = runtime;
    const events: ProjectEvent[] = [];
    try {
      const stop = server.projectEvents.subscribe("p1", event => events.push(event));
      const messages = () => server.messageCenters.forProject("p1").snapshot({ projectId: "p1" });

      await write(real, { a: { command: "a", protocol: "v2" } });
      const effective = await until(() => events.find(event => event.t === "configuration/effective"), "the new definitions");
      assert.deepEqual(effective.changed, ["a"]);
      assert.equal(server.agentDefinitions.forSpawn("p1")[0]!.agentDefinition.protocol, "v2");
      assert.ok(events.some(event => event.t === "agents/changed"));

      await write(real, "{ broken");
      const problem = await until(() => messages()[0], "the problem");
      assert.equal(problem.code, "configuration.file-problem");
      assert.equal(server.agentDefinitions.forSpawn("p1")[0]!.agentDefinition.protocol, "v2", "the last good version");
      await write(real, { a: { command: "a" } });
      await until(() => messages().length === 0 ? true : undefined, "the problem to go");

      await write(join(configDir, "settings.json"), { version: 1, settings: { busySendMode: "sendNow" } });
      const settings = await until(() => events.find(event => event.t === "settings/effective"), "the new settings");
      assert.deepEqual(settings.changed, ["busySendMode"]);
      stop();
    } finally {
      await runtime.dispose();
    }
  });
});
