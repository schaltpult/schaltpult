// 42-03 (CONF-02/CONF-07): the authorized management projection and the
// per-project broadcast. Real HTTP + real WebSocket against the standalone
// server; every state root and config path is a temp directory.

import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStandalone } from "../src/server/server.js";
import { agentDefinitionEntryRevision } from "../src/discovery/catalog.js";
import WebSocket from "ws";

type Frame = Record<string, unknown>;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function boot(stateDir: string) {
  const configPath = join(stateDir, "agents.json");
  const runtime = await startStandalone({ port: 0, config: { kind: "path", path: configPath }, stateDir });
  const origin = new URL(runtime.url).origin;
  const session = await fetch(`${origin}/api/session`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ token: runtime.url.split("#")[1] }),
  });
  assert.equal(session.status, 200);
  const cookie = session.headers.get("set-cookie")!.split(";")[0];
  return {
    runtime,
    origin,
    cookie,
    async call<T>(path: string, init: { method?: string; body?: unknown; cookie?: string | null; origin?: string } = {}): Promise<{ status: number; body: T }> {
      const response = await fetch(`${origin}${path}`, {
        method: init.method ?? "GET",
        headers: {
          origin: init.origin ?? origin,
          ...(init.cookie === null ? {} : { cookie: init.cookie ?? cookie }),
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      const text = await response.text();
      return { status: response.status, body: JSON.parse(text) as T };
    },
  };
}

type ManagementBody = {
  projectId: string;
  canonicalDir: string;
  entries: Array<{
    name: string;
    scope: string;
    entryRevision: string;
    agentDefinition: { command: string; args?: string[]; env?: Record<string, string>; displayName?: string };
    layers: Record<string, { agentDefinition: { command: string; env?: Record<string, string> }; revision: string }>;
  }>;
};

type CatalogBody = { entries: Array<{ name: string; agentDefinition: { command: string; args?: string[]; env?: Record<string, string>; displayName?: string } }> };

/** Collects frames and waits for the first one matching a predicate. */
function client(origin: string, cookie: string): { ws: WebSocket; frames: Frame[]; waitFor(predicate: (frame: Frame) => boolean): Promise<Frame> } {
  const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers: { origin, cookie } });
  const frames: Frame[] = [];
  ws.on("message", data => { frames.push(JSON.parse(data.toString()) as Frame); });
  return {
    ws,
    frames,
    async waitFor(predicate) {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const found = frames.find(predicate);
        if (found !== undefined) return found;
        await sleep(25);
      }
      throw new Error(`frame not received; saw ${JSON.stringify(frames)}`);
    },
  };
}

async function openClient(origin: string, cookie: string) {
  const channel = client(origin, cookie);
  await new Promise<void>((resolve, reject) => {
    channel.ws.once("open", () => resolve());
    channel.ws.once("error", reject);
  });
  await channel.waitFor(frame => frame.type === "session/status");
  return channel;
}

describe("configuration management projection", () => {
  it("returns env, scope and revisions for a saved-but-unopened project and creates no runtime", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-api-state-"));
    const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-config-api-dir-")));
    const projectId = "project-saved-only";
    await writeFile(join(stateDir, "projects.json"), JSON.stringify({
      version: 1,
      projects: [{
        id: projectId,
        displayName: "saved-only",
        chosenPath: projectDir,
        canonicalDir: projectDir,
        createdAt: "2026-11-13T00:00:00.000Z",
        lastOpenedAt: "2026-11-13T00:00:00.000Z",
      }],
    }));
    const server = await boot(stateDir);
    try {
      const agentDefinition = { command: "/bin/agent", args: ["--flag", ""], env: { API_TOKEN: "s3cret" }, displayName: "Managed" };
      const saved = await server.runtime.server.agentDefinitions.save({
        projectId,
        scope: "project",
        name: "custom",
        agentDefinition,
        expectedRevision: null,
      });
      assert.equal(saved.ok, true);
      // The read never activates: no runtime was ever created for this id.
      assert.equal(server.runtime.server.projects.get(projectId), undefined);

      const management = await server.call<ManagementBody>(`/api/projects/${projectId}/configuration`);
      assert.equal(management.status, 200);
      assert.equal(management.body.canonicalDir, projectDir);
      const entry = management.body.entries.find(candidate => candidate.name === "custom");
      assert.ok(entry);
      assert.equal(entry.scope, "project");
      assert.deepEqual(entry.agentDefinition.env, { API_TOKEN: "s3cret" });
      assert.deepEqual(entry.agentDefinition.args, ["--flag", ""]);
      assert.equal(entry.entryRevision, agentDefinitionEntryRevision("custom", agentDefinition));
      assert.deepEqual(entry.layers.project?.agentDefinition.env, { API_TOKEN: "s3cret" });
      assert.equal(typeof entry.layers.project?.revision, "string");

      // The ordinary catalog stays env-free after the same override exists.
      const catalog = await server.call<CatalogBody>(`/api/projects/${projectId}/catalog`);
      assert.equal(catalog.status, 200);
      const projected = catalog.body.entries.find(candidate => candidate.name === "custom");
      assert.ok(projected);
      assert.equal(projected.agentDefinition.env, undefined);
      assert.equal(JSON.stringify(catalog.body).includes("s3cret"), false);
    } finally {
      await server.runtime.dispose();
    }
  });

  it("refuses 401 without a session, 403 on a wrong origin and 404 for an unknown project", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-api-state-"));
    const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-config-api-dir-")));
    const server = await boot(stateDir);
    try {
      const selected = await server.call<{ projectId: string }>("/api/projects/select", { method: "POST", body: { directory: projectDir } });
      assert.equal(selected.status, 200);
      const path = `/api/projects/${selected.body.projectId}/configuration`;
      const anonymous = await server.call(path, { cookie: null });
      assert.equal(anonymous.status, 401);
      const foreign = await server.call(path, { origin: "http://evil.example" });
      assert.equal(foreign.status, 403);
      const unknown = await server.call("/api/projects/not-a-project/configuration");
      assert.equal(unknown.status, 404);
    } finally {
      await server.runtime.dispose();
    }
  });

  it("surfaces an unreadable store state and diagnostics on both routes while refusing writes", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-api-state-"));
    const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-config-api-dir-")));
    await writeFile(join(stateDir, "agents.json"), "{ not json", "utf8");
    const server = await boot(stateDir);
    try {
      const selected = await server.call<{ projectId: string }>("/api/projects/select", { method: "POST", body: { directory: projectDir } });
      assert.equal(selected.status, 200);
      const projectId = selected.body.projectId;
      const management = await server.call<{ store: { state: string }; diagnostics: string[]; source: { kind: string } }>(`/api/projects/${projectId}/configuration`);
      assert.equal(management.status, 200);
      assert.equal(management.body.store.state, "error");
      assert.equal(management.body.source.kind, "config-error");
      assert.ok(management.body.diagnostics.some(line => /malformed JSON/.test(line)));

      const catalog = await server.call<{ store: { state: string }; diagnostics: string[] }>(`/api/projects/${projectId}/catalog`);
      assert.equal(catalog.status, 200);
      assert.equal(catalog.body.store.state, "error");
      assert.ok(catalog.body.diagnostics.some(line => /malformed JSON/.test(line)));

      const channel = await openClient(server.origin, server.cookie);
      try {
        channel.ws.send(JSON.stringify({
          command: "configuration/agent-definition-save",
          projectId,
          scope: "global",
          name: "refused",
          agentDefinition: { command: "/bin/refused" },
          expectedRevision: null,
        }));
        const rejected = await channel.waitFor(frame => frame.t === "configuration/rejected");
        assert.equal(rejected.reason, "config-error");
      } finally {
        channel.ws.terminate();
      }
      assert.equal(await readFile(join(stateDir, "agents.json"), "utf8"), "{ not json");
    } finally {
      await server.runtime.dispose();
    }
  });

  it("surfaces raw records skipped during load without hiding valid siblings", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-api-state-"));
    const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-config-api-dir-")));
    await writeFile(join(stateDir, "agents.json"), JSON.stringify({
      good: { command: "/bin/good" },
      broken: { args: [1] },
    }), "utf8");
    const server = await boot(stateDir);
    try {
      const selected = await server.call<{ projectId: string }>("/api/projects/select", { method: "POST", body: { directory: projectDir } });
      assert.equal(selected.status, 200);
      const projectId = selected.body.projectId;
      const management = await server.call<{ entries: Array<{ name: string }>; diagnostics: string[]; store: { state: string } }>(`/api/projects/${projectId}/configuration`);
      assert.equal(management.body.store.state, "ready");
      assert.ok(management.body.entries.some(entry => entry.name === "good"));
      assert.ok(management.body.diagnostics.some(line => /broken/.test(line)));
      assert.equal(management.body.entries.some(entry => entry.name === "broken"), false);
    } finally {
      await server.runtime.dispose();
    }
  });
});

describe("configuration broadcasts", () => {
  it("refuses invalid agent definition payloads without writing anything and keeps the connection usable", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-api-state-"));
    const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-config-api-dir-")));
    const server = await boot(stateDir);
    const selected = await server.call<{ projectId: string }>("/api/projects/select", { method: "POST", body: { directory: projectDir } });
    assert.equal(selected.status, 200);
    const projectId = selected.body.projectId;
    const channel = await openClient(server.origin, server.cookie);
    try {
      channel.ws.send(JSON.stringify({ command: "configuration/read", projectId }));
      await channel.waitFor(frame => frame.t === "configuration/management");

      // Unknown envelope key, lossy argv and an oversized env value: all must
      // be refused before the layer, so no document is created.
      for (const agentDefinition of [{ command: "/bin/forged", args: [1] }, { command: "/bin/forged", env: { BLOB: "x".repeat(70_000) } }]) {
        channel.ws.send(JSON.stringify({
          command: "configuration/agent-definition-save",
          projectId,
          scope: "project",
          name: "forged",
          agentDefinition: agentDefinition,
          expectedRevision: null,
        }));
      }
      channel.ws.send(JSON.stringify({
        command: "configuration/agent-definition-save",
        projectId,
        scope: "project",
        name: "forged",
        agentDefinition: { command: "/bin/forged" },
        expectedRevision: null,
        owner: "someone-else",
      }));
      await sleep(300);
      assert.equal(channel.frames.some(frame => frame.t === "configuration/saved"), false);
      await assert.rejects(readFile(join(stateDir, "configuration.json"), "utf8"), /ENOENT/);

      // The refusal is per-command only: the same socket still saves a valid
      // literal vector afterwards.
      channel.ws.send(JSON.stringify({
        command: "configuration/agent-definition-save",
        projectId,
        scope: "project",
        name: "forged",
        agentDefinition: { command: "/bin/ok", args: [""], env: { K: "" } },
        expectedRevision: null,
      }));
      const saved = await channel.waitFor(frame => frame.t === "configuration/saved");
      assert.equal(saved.name, "forged");
      const file = JSON.parse(await readFile(join(stateDir, "configuration.json"), "utf8")) as {
        records: Array<{ projectId: string; agentDefinitions: Record<string, unknown> }>;
      };
      assert.deepEqual(file.records.find(record => record.projectId === projectId)?.agentDefinitions.forged, {
        command: "/bin/ok",
        args: [""],
        env: { K: "" },
      });
    } finally {
      channel.ws.terminate();
      await server.runtime.dispose();
    }
  });

  it("an accepted save reaches every tab of that project and no other project", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-api-state-"));
    const one = await realpath(await mkdtemp(join(tmpdir(), "acp-config-api-one-")));
    const two = await realpath(await mkdtemp(join(tmpdir(), "acp-config-api-two-")));
    const server = await boot(stateDir);
    const oneSelected = await server.call<{ projectId: string }>("/api/projects/select", { method: "POST", body: { directory: one } });
    const twoSelected = await server.call<{ projectId: string }>("/api/projects/select", { method: "POST", body: { directory: two } });
    assert.equal(oneSelected.status, 200);
    assert.equal(twoSelected.status, 200);
    const firstId = oneSelected.body.projectId;
    const secondId = twoSelected.body.projectId;
    const first = await openClient(server.origin, server.cookie);
    const sameProject = await openClient(server.origin, server.cookie);
    const otherProject = await openClient(server.origin, server.cookie);
    try {
      for (const [channel, projectId] of [[first, firstId], [sameProject, firstId], [otherProject, secondId]] as const) {
        channel.ws.send(JSON.stringify({ command: "configuration/read", projectId }));
        await channel.waitFor(frame => frame.t === "configuration/management" && frame.projectId === projectId);
      }

      first.ws.send(JSON.stringify({
        command: "configuration/agent-definition-save",
        projectId: firstId,
        scope: "project",
        name: "shared",
        agentDefinition: { command: "/bin/shared", args: ["", "--x"], env: { SECRET: "never-broadcast" } },
        expectedRevision: null,
      }));
      const saved = await first.waitFor(frame => frame.t === "configuration/saved");
      assert.equal(saved.name, "shared");

      for (const channel of [first, sameProject]) {
        const snapshot = await channel.waitFor(frame => frame.t === "configuration/effective" && frame.projectId === firstId);
        assert.equal(typeof snapshot.revision, "string");
        assert.deepEqual(snapshot.changed, ["shared"]);
        const entries = snapshot.entries as Array<{ name: string; scope: string; agentDefinition: { env?: unknown; args?: string[] }; layers: Record<string, { agentDefinition: { env?: unknown } }> }>;
        const entry = entries.find(candidate => candidate.name === "shared");
        assert.ok(entry);
        assert.equal(entry.scope, "project");
        assert.deepEqual(entry.agentDefinition.args, ["", "--x"]);
        // T-42-10: env is never serialized into a broadcast snapshot.
        assert.equal(entry.agentDefinition.env, undefined);
        assert.equal(entry.layers.project?.agentDefinition.env, undefined);
        assert.equal(JSON.stringify(snapshot).includes("never-broadcast"), false);
      }

      await sleep(300);
      assert.equal(otherProject.frames.some(frame => frame.t === "configuration/effective"), false);
    } finally {
      first.ws.terminate();
      sameProject.ws.terminate();
      otherProject.ws.terminate();
      await server.runtime.dispose();
    }
  });

  it("a stale save reaches the requester as a rejected response with the current entry including env", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-api-state-"));
    const projectDir = await realpath(await mkdtemp(join(tmpdir(), "acp-config-api-dir-")));
    const server = await boot(stateDir);
    const selected = await server.call<{ projectId: string }>("/api/projects/select", { method: "POST", body: { directory: projectDir } });
    assert.equal(selected.status, 200);
    const projectId = selected.body.projectId;
    const channel = await openClient(server.origin, server.cookie);
    try {
      channel.ws.send(JSON.stringify({ command: "configuration/read", projectId }));
      await channel.waitFor(frame => frame.t === "configuration/management");
      channel.ws.send(JSON.stringify({
        command: "configuration/agent-definition-save",
        projectId,
        scope: "project",
        name: "conflict",
        agentDefinition: { command: "/bin/current", env: { TOKEN: "current-env" } },
        expectedRevision: null,
      }));
      await channel.waitFor(frame => frame.t === "configuration/saved");

      channel.ws.send(JSON.stringify({
        command: "configuration/agent-definition-save",
        projectId,
        scope: "project",
        name: "conflict",
        agentDefinition: { command: "/bin/mine" },
        expectedRevision: "not-the-current-revision",
      }));
      const rejected = await channel.waitFor(frame => frame.t === "configuration/rejected");
      assert.equal(rejected.reason, "stale");
      assert.equal(rejected.scope, "project");
      assert.equal(typeof rejected.entryRevision, "string");
      assert.deepEqual(rejected.current, { command: "/bin/current", env: { TOKEN: "current-env" } });
    } finally {
      channel.ws.terminate();
      await server.runtime.dispose();
    }
  });

  it("an accepted global save reaches tabs bound to every project", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-api-state-"));
    const one = await realpath(await mkdtemp(join(tmpdir(), "acp-config-api-one-")));
    const two = await realpath(await mkdtemp(join(tmpdir(), "acp-config-api-two-")));
    const server = await boot(stateDir);
    const oneSelected = await server.call<{ projectId: string }>("/api/projects/select", { method: "POST", body: { directory: one } });
    const twoSelected = await server.call<{ projectId: string }>("/api/projects/select", { method: "POST", body: { directory: two } });
    assert.equal(oneSelected.status, 200);
    assert.equal(twoSelected.status, 200);
    const firstId = oneSelected.body.projectId;
    const secondId = twoSelected.body.projectId;
    const first = await openClient(server.origin, server.cookie);
    const other = await openClient(server.origin, server.cookie);
    try {
      for (const [channel, projectId] of [[first, firstId], [other, secondId]] as const) {
        channel.ws.send(JSON.stringify({ command: "configuration/read", projectId }));
        await channel.waitFor(frame => frame.t === "configuration/management" && frame.projectId === projectId);
      }

      first.ws.send(JSON.stringify({
        command: "configuration/agent-definition-save",
        projectId: firstId,
        scope: "global",
        name: "everywhere",
        agentDefinition: { command: "/bin/everywhere" },
        expectedRevision: null,
      }));
      await first.waitFor(frame => frame.t === "configuration/saved");

      for (const [channel, projectId] of [[first, firstId], [other, secondId]] as const) {
        const snapshot = await channel.waitFor(frame => frame.t === "configuration/effective" && frame.projectId === projectId);
        const entries = snapshot.entries as Array<{ name: string }>;
        assert.ok(entries.some(entry => entry.name === "everywhere"), `${projectId} must receive the global entry`);
      }
    } finally {
      first.ws.terminate();
      other.ws.terminate();
      await server.runtime.dispose();
    }
  });
});
