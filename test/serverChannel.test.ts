import assert from "node:assert/strict";
import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createStandaloneServer, startStandalone } from "../src/server/server.js";
import { connectClient, openSocket } from "./support/wsClient.js";
import { loginCookie, loginCookieForToken, selectProjectId } from "./support/standaloneApi.js";
import { startInProcessChannel } from "./support/inProcessChannel.js";
import { tempDirs } from "./support/tempDir.js";

const dirs = tempDirs();

// Every temp directory this suite creates is removed after each test.
afterEach(() => dirs.cleanup());

/** Admit one authorized socket, collect its first frame, and stop the server. */
async function firstFrame(): Promise<Record<string, unknown>> {
  const server = createStandaloneServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    const response = await fetch(`${origin}/api/session`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ token: server.bootstrapToken }) });
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    const client = await connectClient(origin, cookie);
    try {
      return client.frames[0]!;
    } finally {
      client.terminate();
    }
  } finally {
    server.disposeChannels();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe("standalone channel", () => {
  it("a second welcome click refuses to launch when the consent write still fails (WR-10)", async () => {
    const projectDir = await dirs.dir("acp-channel-project-");
    const agentDefinition = { command: "/bin/agent", args: ["--x"] };
    const channel = await startInProcessChannel({
      runtimeId: "consent-flush-runtime",
      entries: [{ name: "agent", agentDefinition }],
      createHostDeps: () => { throw new Error("unused"); },
    });
    try {
      const projects = channel.projects;
      const selected = await projects.select(projectDir);
      assert.equal(selected.ok, true);
      if (!selected.ok) return;
      const runtime = projects.get(selected.projectId)!;
      runtime.consent.grant("agent", agentDefinition);
      runtime.consent.flush = () => Promise.reject(new Error("disk full"));

      const client = await connectClient(channel.origin, channel.cookie);
      try {
        // The grant is in memory but its durable write fails: a second click
        // sees has() true and must still refuse the launch.
        client.send({ command: "welcome/click", projectId: selected.projectId, name: "agent" });
        const notice = await client.waitFor(frame => frame.t === "notice", "consent refusal notice");
        assert.match(String(notice.text), /Consent could not be saved/);
        assert.match(String(notice.text), /disk full/);
        assert.match(String(notice.text), /launch was refused/);
        assert.equal(runtime.application(), undefined, "nothing may be constructed or spawned");
        assert.equal(client.frames.some(frame => frame.t === "view" && frame.view === "show-chat"), false);
      } finally {
        client.terminate();
      }
    } finally {
      await channel.dispose();
    }
  });

  it("refuses unauthorized upgrades and closes a channel after logout", async () => {
    const server = createStandaloneServer();
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address(); assert.ok(address && typeof address !== "string");
      const origin = `http://127.0.0.1:${address.port}`;
      const response = await fetch(`${origin}/api/session`, { method: "POST", headers: { origin }, body: JSON.stringify({ token: server.bootstrapToken }) });
      const cookie = response.headers.get("set-cookie")!.split(";")[0];
      const deniedHeaders: Array<Record<string, string>> = [
        { cookie },
        { origin: "http://evil.example", cookie },
        { origin },
        { origin, cookie, "sec-fetch-site": "none" },
      ];
      for (const headers of deniedHeaders) {
        const status = await new Promise<number>((resolve, reject) => {
          let settled = false;
          const ws = openSocket(origin, cookie, {
            includeDefaultHeaders: false,
            headers,
            onUnexpectedResponse: (res) => {
              if (settled) return;
              settled = true;
              resolve(res.statusCode!);
            },
          });
          ws.once("open", () => { ws.terminate(); reject(new Error("unauthorized socket admitted")); });
          ws.once("error", reject);
        });
        assert.ok(status === 401 || status === 403);
      }
      const client = await connectClient(origin, cookie);
      try {
        const closed = new Promise<number>(resolve => client.ws.once("close", resolve));
        assert.equal((await fetch(`${origin}/api/logout`, { method: "POST", headers: { origin, cookie } })).status, 200);
        assert.equal(await closed, 1008);
      } finally { client.terminate(); }
    } finally { server.disposeChannels(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("a bound browser connection receives a t:\"agents\" snapshot built from the catalog", async function () {
    this.timeout(15000);
    const stateDir = await dirs.dir("acp-agents-state-");
    const configDir = await dirs.dir("acp-agents-config-");
    const configPath = join(configDir, "agents.json");
    await writeFile(configPath, JSON.stringify({ "demo-agent": { command: "demo-agent", args: ["--acp"] } }));
    const projectDir = await realpath(await dirs.dir("acp-agents-project-"));
    const server = createStandaloneServer({ config: { kind: "path", path: configPath }, stateDir });
    await Promise.all([server.agentDefinitions.load(), server.consent.load()]);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const origin = `http://127.0.0.1:${address.port}`;
      const cookie = await loginCookieForToken(origin, server.bootstrapToken);
      const projectId = await selectProjectId(origin, cookie, projectDir);

      const client = await connectClient(origin, cookie);
      try {
        await client.waitFor(value => value.t === "agents", "initial agents snapshot");
        // A project-targeting command binds the connection and republishes.
        client.send({ command: "settings/read", projectId });
        const frame = await client.waitFor(value => value.t === "agents" && typeof value.snapshot === "object"
          && (value.snapshot as { rev?: number }).rev !== 1, "rebound agents snapshot");
        const snapshot = frame.snapshot as { rev: number; rows: Array<Record<string, unknown>>; permittedActions: string[] };
        assert.equal(typeof snapshot.rev, "number");
        assert.deepEqual(snapshot.permittedActions, ["toggle-expand", "refresh", "copy-session-id", "forget-session", "delete-session", "load-more", "open-session", "consent", "authenticate", "retry", "add"]);
        assert.ok(snapshot.rows.length >= 1, "the configured catalog contributes at least one agent row");
        assert.deepEqual(snapshot.rows.map(row => row.id), ["agent:demo-agent"]);
        assert.equal(snapshot.rows[0].type, "agent");
      } finally {
        client.terminate();
      }
    } finally {
      server.disposeChannels();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it("admits an authorized socket and acknowledges status", async () => {
    const frame = await firstFrame();
    // 48-01 (TAB-02): the frame now names this connection's tabId — the origin
    // stamp for cross-tab notices and the identity the browser compares against.
    assert.deepEqual(Object.keys(frame).sort(), ["features", "runtimeId", "status", "tabId", "type"]);
    assert.equal(frame.type, "session/status");
    assert.equal(frame.status, "authorized");
    assert.match(String(frame.runtimeId), /^[A-Za-z0-9_-]{22}$/);
    assert.match(String(frame.tabId), /^[0-9a-f]{16}$/);
  });

  // 42-02 (CONF-03): a click naming an agent definition absent from the current effective
  // catalog is an actionable refusal — never a consent card, never a capture.
  it("emits configuration/missing-agent-definition for an absent welcome/click entry", async () => {
    const stateDir = await dirs.dir("acp-channel-state-");
    const projectDir = await dirs.dir("acp-channel-project-");
    let runtime: Awaited<ReturnType<typeof startStandalone>> | undefined;
    try {
      runtime = await startStandalone({ port: 0, config: { kind: "path", path: join(stateDir, "agents.json") }, stateDir });
      const origin = new URL(runtime.url).origin;
      const cookie = await loginCookie(origin, runtime.url);
      const projectId = await selectProjectId(origin, cookie, projectDir);

      const client = await connectClient(origin, cookie);
      try {
        client.send({ command: "welcome/click", projectId, name: "missing-agent-definition" });
        const message = await client.waitFor(frame => frame.t === "configuration/missing-agent-definition", "missing-agent-definition frame");
        assert.equal(message.projectId, projectId);
        assert.equal(message.name, "missing-agent-definition");
        assert.match(String(message.reason), /not in the current effective catalog/);
        assert.equal(String(message.hint), "Open Agent definitions to add or restore this agent definition.");
        assert.equal(client.frames.some(frame => frame.t === "view" && frame.view === "consent"), false, "no consent card");
      } finally {
        client.terminate();
      }
    } finally {
      await runtime?.dispose();
    }
  });
});
