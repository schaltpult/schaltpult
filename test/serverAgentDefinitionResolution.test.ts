// 42-01: live effective resolution over the two standalone layers. The
// first case is the tracer's end-to-end path: a real authorized socket saves a
// project override and the runtime's catalog() reflects it without any
// per-connection snapshot.

import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { startStandalone } from "../src/server/server.js";
import { createAgentDefinitionResolver } from "../src/server/agentDefinitions.js";
import { createConfigurationStore } from "../src/server/configurationStore.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createProjectRuntimes } from "../src/server/projects.js";
import { agentDefinitionEntryRevision, resolveEffectiveAgentDefinitions, toCatalogEntry } from "../src/discovery/catalog.js";
import { noopLog } from "../src/util/log.js";

type Frame = Record<string, unknown>;

const sampleAgentDefinition = { command: "/usr/bin/agent", args: ["--a", ""], env: { K: "V" }, displayName: "Smoke" };

async function boot() {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-resolution-state-"));
  const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-resolution-project-")));
  const configPath = join(await mkdtemp(join(tmpdir(), "acp-resolution-home-")), "agents.json");
  const runtime = await startStandalone({ port: 0, config: { kind: "path", path: configPath }, stateDir });
  const url = new URL(runtime.url);
  const origin = url.origin;
  const session = await fetch(`${origin}/api/session`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ token: url.hash.slice(1) }),
  });
  const cookie = session.headers.get("set-cookie")!.split(";")[0];
  const selected = await fetch(`${origin}/api/projects/select`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ directory: projectDir }),
  });
  const selection = await selected.json() as { projectId?: string };
  assert.equal(selected.status, 200);
  assert.ok(typeof selection.projectId === "string");
  return { runtime, stateDir, projectDir, configPath, origin, cookie, projectId: selection.projectId };
}

type Socket = { ws: WebSocket; next(): Promise<Frame> };

function connect(origin: string, cookie: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers: { origin, cookie } });
    const queue: Frame[] = [];
    const waiters: ((frame: Frame) => void)[] = [];
    ws.on("message", data => {
      const frame = JSON.parse(data.toString()) as Frame;
      const waiter = waiters.shift();
      if (waiter !== undefined) waiter(frame);
      else queue.push(frame);
    });
    ws.once("error", reject);
    ws.once("open", () => resolve({
      ws,
      next: () => new Promise<Frame>(done => {
        const queued = queue.shift();
        if (queued !== undefined) done(queued);
        else waiters.push(done);
      }),
    }));
  });
}

async function until(socket: Socket, type: string): Promise<Frame> {
  for (;;) {
    const frame = await socket.next();
    if (frame.t === type) return frame;
  }
}

describe("effective agent definition resolution", () => {
  it("an authorized socket save lands durably and runtime.catalog() resolves it live with scope project", async () => {
    const booted = await boot();
    const socket = await connect(booted.origin, booted.cookie);
    try {
      await socket.next(); // session/status
      const before = (await readdir(booted.projectDir)).sort();
      socket.ws.send(JSON.stringify({
        command: "configuration/agent-definition-save",
        projectId: booted.projectId,
        scope: "project",
        name: "smoke",
        agentDefinition: sampleAgentDefinition,
        expectedRevision: null,
      }));
      const saved = await until(socket, "configuration/saved");
      assert.equal(saved.name, "smoke");
      assert.equal(saved.scope, "project");
      assert.equal(typeof saved.entryRevision, "string");

      const file = JSON.parse(await readFile(join(booted.stateDir, "configuration.json"), "utf8")) as {
        version: number;
        records: { projectId: string; agentDefinitions: Record<string, unknown> }[];
      };
      assert.equal(file.version, 2);
      const record = file.records.find(candidate => candidate.projectId === booted.projectId);
      assert.ok(record);
      assert.deepEqual(record.agentDefinitions.smoke, sampleAgentDefinition);

      const runtime = booted.runtime.server.projects.get(booted.projectId);
      assert.ok(runtime);
      const entry = runtime.catalog().find(candidate => candidate.name === "smoke");
      assert.ok(entry);
      // runtime.catalog() is the internal spawn seam: env must survive.
      assert.deepEqual(entry.agentDefinition, { command: "/usr/bin/agent", args: ["--a", ""], env: { K: "V" }, displayName: "Smoke" });

      const snapshot = await booted.runtime.server.agentDefinitions.snapshot(booted.projectId);
      assert.equal(snapshot.find(candidate => candidate.name === "smoke")?.scope, "project");

      assert.deepEqual((await readdir(booted.projectDir)).sort(), before, "no file may land inside a project repository");
    } finally {
      socket.ws.terminate();
      await booted.runtime.dispose();
    }
  });
});

describe("layered resolver contract", () => {
  it("precedence is global → project with scope attribution", () => {
    const effective = resolveEffectiveAgentDefinitions({
      global: { "demo-agent": { command: "/bin/global", args: [] }, shared: { command: "/bin/shared" } },
      project: { "demo-agent": { command: "/bin/project", args: [""] } },
    });
    const by = (name: string) => effective.find(entry => entry.name === name)!;
    assert.equal(by("demo-agent").scope, "project");
    assert.equal(by("demo-agent").agentDefinition.command, "/bin/project");
    assert.equal(by("shared").scope, "global");
    assert.equal(by("shared").agentDefinition.command, "/bin/shared");
  });

  it("a project-only name is listed and empty maps resolve to nothing", () => {
    assert.deepEqual(
      resolveEffectiveAgentDefinitions({ global: {}, project: { extra: { command: "/bin/extra" } } }).map(entry => entry.name),
      ["extra"],
    );
    assert.deepEqual(
      resolveEffectiveAgentDefinitions({ global: {}, project: {} }),
      [],
    );
  });

  it("higher layers replace the whole agent definition — displayName is never inherited", () => {
    const effective = resolveEffectiveAgentDefinitions({
      global: { "demo-agent": { command: "demo-agent", args: ["--acp"], displayName: "Demo Agent" } },
      project: { "demo-agent": { command: "/bin/override" } },
    });
    const entry = effective.find(candidate => candidate.name === "demo-agent")!;
    assert.deepEqual(entry.agentDefinition, { command: "/bin/override" });
    assert.equal("displayName" in entry.agentDefinition, false);
    // Lower layers stay inspectable for the expandable view.
    assert.equal(entry.layers.global?.agentDefinition.displayName, "Demo Agent");
  });

  it("undefined, [] and [\"\"] args remain three distinct literal values through resolution", () => {
    const effective = resolveEffectiveAgentDefinitions({
      global: {
        omitted: { command: "a" },
        empty: { command: "b", args: [] },
        oneEmpty: { command: "c", args: [""] },
      },
      project: {},
    });
    const by = (name: string) => effective.find(entry => entry.name === name)!.agentDefinition;
    assert.equal(by("omitted").args, undefined);
    assert.deepEqual(by("empty").args, []);
    assert.deepEqual(by("oneEmpty").args, [""]);
  });

  it("env is carried on the effective agent definition but omitted from the ordinary projection", () => {
    const effective = resolveEffectiveAgentDefinitions({
      global: {},
      project: { smoke: { command: "/bin/smoke", env: { SECRET: "value", LANG: "C" } } },
    }).find(entry => entry.name === "smoke")!;
    assert.deepEqual(effective.agentDefinition.env, { SECRET: "value", LANG: "C" });
    const projected = toCatalogEntry(effective);
    assert.equal("env" in projected.agentDefinition, false);
    assert.equal(JSON.stringify(projected).includes("SECRET"), false);
  });

  it("entry revisions are content-derived and stable; env key order does not matter", () => {
    const a = agentDefinitionEntryRevision("smoke", { command: "/bin/smoke", args: ["x"], env: { A: "1", B: "2" } });
    const b = agentDefinitionEntryRevision("smoke", { command: "/bin/smoke", args: ["x"], env: { B: "2", A: "1" } });
    assert.equal(a, b);
    assert.notEqual(a, agentDefinitionEntryRevision("smoke", { command: "/bin/smoke", args: ["x"], env: { A: "1", B: "3" } }));
    assert.notEqual(a, agentDefinitionEntryRevision("other", { command: "/bin/smoke", args: ["x"], env: { A: "1", B: "2" } }));
    // ABA is accepted: the revision is content only (no envelope, A1 resolved).
    assert.equal(
      agentDefinitionEntryRevision("smoke", { command: "/bin/smoke" }),
      agentDefinitionEntryRevision("smoke", { command: "/bin/smoke" }),
    );
  });

  it("the effective list is name-sorted regardless of the defining layer", () => {
    const effective = resolveEffectiveAgentDefinitions({
      global: { zeta: { command: "z" }, alpha: { command: "a" } },
      project: { bravo: { command: "b" }, mike: { command: "m" } },
    });
    assert.deepEqual(effective.map(entry => entry.name), ["alpha", "bravo", "mike", "zeta"]);
  });
});

describe("resolver stores", () => {
  async function fixture() {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-resolution-state-"));
    const configPath = join(await mkdtemp(join(tmpdir(), "acp-resolution-home-")), "agents.json");
    const configuration = createConfigurationStore({ stateDir, log: noopLog });
    const resolver = createAgentDefinitionResolver({ configPath, configuration, log: noopLog });
    await resolver.load();
    return { stateDir, configPath, configuration, resolver };
  }

  it("a project override shadows a global entry; removing it reveals the global entry again", async () => {
    const { resolver } = await fixture();
    const globalSaved = await resolver.save({
      projectId: "p1",
      scope: "global",
      name: "demo-agent",
      agentDefinition: { command: "demo-agent", args: ["--acp"] },
      expectedRevision: null,
    });
    assert.equal(globalSaved.ok, true);
    if (!globalSaved.ok) return;
    const before = (await resolver.snapshot(undefined)).find(entry => entry.name === "demo-agent")!;
    assert.equal(before.scope, "global");
    assert.deepEqual(before.agentDefinition, { command: "demo-agent", args: ["--acp"] });
    const saved = await resolver.save({
      projectId: "p1",
      scope: "project",
      name: "demo-agent",
      agentDefinition: { command: "/bin/project-demo-agent", args: [] },
      expectedRevision: null,
    });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    const shadowed = (await resolver.snapshot("p1")).find(entry => entry.name === "demo-agent")!;
    assert.equal(shadowed.scope, "project");
    assert.equal(shadowed.agentDefinition.command, "/bin/project-demo-agent");
    assert.deepEqual(shadowed.layers.global?.agentDefinition, { command: "demo-agent", args: ["--acp"] });
    const removed = await resolver.remove({ projectId: "p1", scope: "project", name: "demo-agent", expectedRevision: saved.entryRevision });
    assert.equal(removed.ok, true);
    const revealed = (await resolver.snapshot("p1")).find(entry => entry.name === "demo-agent")!;
    assert.equal(revealed.scope, "global");
    assert.deepEqual(revealed.agentDefinition, { command: "demo-agent", args: ["--acp"] });
  });

  it("runtime.catalog() observes a project change without reactivation", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-resolution-state-"));
    const configPath = join(await mkdtemp(join(tmpdir(), "acp-resolution-home-")), "agents.json");
    await writeFile(configPath, JSON.stringify({ "demo-agent": { command: "demo-agent", args: ["--acp"] } }), "utf8");
    const configuration = createConfigurationStore({ stateDir, log: noopLog });
    const resolver = createAgentDefinitionResolver({ configPath, configuration, log: noopLog });
    await resolver.load();
    const projects = createProjectRuntimes(
      createProjectCatalog({ stateDir, log: noopLog }),
      { catalogFor: projectId => resolver.forSpawn(projectId) },
    );
    const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-resolution-project-")));
    const selected = await projects.select(dir);
    assert.equal(selected.ok, true);
    if (!selected.ok) return;
    const runtime = projects.get(selected.projectId)!;
    assert.deepEqual(runtime.catalog().find(entry => entry.name === "demo-agent")?.agentDefinition, { command: "demo-agent", args: ["--acp"] });
    const saved = await resolver.save({
      projectId: selected.projectId,
      scope: "project",
      name: "demo-agent",
      agentDefinition: { command: "/bin/project-demo-agent", args: [""], env: { TOKEN: "secret" } },
      expectedRevision: null,
    });
    assert.equal(saved.ok, true);
    // The spawn seam must carry env verbatim; the browser projection must not.
    assert.deepEqual(
      runtime.catalog().find(entry => entry.name === "demo-agent")?.agentDefinition,
      { command: "/bin/project-demo-agent", args: [""], env: { TOKEN: "secret" } },
    );
    assert.equal("env" in resolver.effective(selected.projectId).find(entry => entry.name === "demo-agent")!.agentDefinition, false);
    const snapshot = await resolver.snapshot(selected.projectId);
    assert.equal(snapshot.find(entry => entry.name === "demo-agent")?.scope, "project");
  });

  it("the ordinary catalog route omits env while the management snapshot carries it", async () => {
    const booted = await boot();
    const socket = await connect(booted.origin, booted.cookie);
    try {
      await socket.next();
      socket.ws.send(JSON.stringify({
        command: "configuration/agent-definition-save",
        projectId: booted.projectId,
        scope: "project",
        name: "smoke",
        agentDefinition: { command: "/bin/smoke", env: { SECRET: "value" } },
        expectedRevision: null,
      }));
      await until(socket, "configuration/saved");
      const response = await fetch(`${booted.origin}/api/projects/${booted.projectId}/catalog`, {
        headers: { origin: booted.origin, cookie: booted.cookie },
      });
      const body = await response.json() as { entries: { name: string; agentDefinition: Record<string, unknown> }[] };
      const smoke = body.entries.find(entry => entry.name === "smoke");
      assert.ok(smoke);
      assert.equal("env" in smoke.agentDefinition, false);
      assert.equal(JSON.stringify(body).includes("SECRET"), false);
      const management = await booted.runtime.server.agentDefinitions.snapshot(booted.projectId);
      assert.deepEqual(management.find(entry => entry.name === "smoke")?.agentDefinition.env, { SECRET: "value" });
    } finally {
      socket.ws.terminate();
      await booted.runtime.dispose();
    }
  });
});
