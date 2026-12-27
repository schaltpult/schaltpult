// 42-02 (CONF-06): durable project-scoped consent under the state root.
// Grants survive restart, identity is exactly (agent, command, args), revoke is
// tuple-exact, and a corrupt/future-version document confers no trust and is
// never rewritten as empty.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { createConsentFile } from "../src/server/consentFile.js";
import { parseTrustedIdentity } from "../src/storage/consentIdentity.js";
import { startStandalone } from "../src/server/server.js";
import { noopLog } from "../src/util/log.js";

const demoAgent = { command: "demo-agent", args: ["--acp"] };
const other = { command: "demo-agent", args: ["--other"] };
const EMPTY_ENV_DIGEST = createHash("sha256").update("[]").digest("hex");

async function stateDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "acp-consent-"));
}

async function readDocument(dir: string): Promise<{ version: unknown; records: Array<{ projectId: string; grants: unknown[] }> }> {
  return JSON.parse(await readFile(join(dir, "consent.json"), "utf8")) as {
    version: unknown;
    records: Array<{ projectId: string; grants: unknown[] }>;
  };
}

describe("consent.json durability", () => {
  it("a grant survives a simulated restart over the same state root", async () => {
    const dir = await stateDir();
    const first = createConsentFile({ stateDir: dir, log: noopLog });
    await first.load();
    first.store("project-1").grant("demo-agent", demoAgent);
    await first.store("project-1").flush();

    const second = createConsentFile({ stateDir: dir, log: noopLog });
    const snapshot = await second.load();
    assert.equal(snapshot.state, "ready");
    assert.equal(second.store("project-1").has("demo-agent", demoAgent), true);
    assert.equal(second.store("project-2").has("demo-agent", demoAgent), false, "grants stay project-scoped");
  });

  it("a grant issued while the durable read is still pending is persisted before flush resolves", async () => {
    const dir = await stateDir();
    const file = createConsentFile({ stateDir: dir, log: noopLog });
    // Deliberately do not await load(): the read has not settled when the
    // grant is issued. flush() must await the read, apply the mutation and
    // write the document — never resolve with the grant absent.
    const store = file.store("project-early");
    store.grant("demo-agent", demoAgent);
    await store.flush();
    const document = await readDocument(dir);
    const record = document.records.find(entry => entry.projectId === "project-early");
    assert.ok(record);
    assert.equal(record.grants.length, 1);

    const restarted = createConsentFile({ stateDir: dir, log: noopLog });
    await restarted.load();
    assert.equal(restarted.store("project-early").has("demo-agent", demoAgent), true);
  });

  it("env changes require a new grant and env values never reach the file", async () => {
    const dir = await stateDir();
    const file = createConsentFile({ stateDir: dir, log: noopLog });
    await file.load();
    const store = file.store("project-1");
    const secret = "file-secret-value";
    store.grant("demo-agent", { ...demoAgent, env: { LANG: "C", SECRET: secret } });
    await store.flush();

    // Key order does not matter; added, removed or changed env does.
    assert.equal(store.has("demo-agent", { ...demoAgent, env: { SECRET: secret, LANG: "C" } }), true);
    assert.equal(store.has("demo-agent", demoAgent), false, "removing env needs consent");
    assert.equal(store.has("demo-agent", { ...demoAgent, env: { LANG: "C", SECRET: secret, EXTRA: "1" } }), false, "adding env needs consent");
    assert.equal(store.has("demo-agent", { ...demoAgent, env: { LANG: "C", SECRET: `${secret}-changed` } }), false, "changing a value needs consent");
    // A command or args edit re-asks.
    assert.equal(store.has("demo-agent", { ...demoAgent, args: ["--acp", "--debug"], env: { LANG: "C", SECRET: secret } }), false);
    assert.equal(store.has("demo-agent", { command: "other", args: ["--acp"], env: { LANG: "C", SECRET: secret } }), false);

    const raw = await readFile(join(dir, "consent.json"), "utf8");
    assert.equal(raw.includes(secret), false, "consent.json never carries env values");
    assert.equal(raw.includes("\"envKeys\""), true);
    const document = JSON.parse(raw) as { records: Array<{ grants: Array<{ envKeys: string[]; envDigest: string }> }> };
    const grant = document.records[0]!.grants[0]!;
    assert.deepEqual(grant.envKeys, ["LANG", "SECRET"]);
    assert.match(grant.envDigest, /^[0-9a-f]{64}$/);
  });

  it("a v1 record in consent.json confers no trust and is preserved on the next write", async () => {
    const dir = await stateDir();
    const v1Record = { v: 1, agent: "demo-agent", command: "demo-agent", args: ["--acp"], grantedAt: "2020-01-01T00:00:00.000Z" };
    await writeFile(join(dir, "consent.json"), `${JSON.stringify({
      version: 1,
      records: [{ projectId: "project-1", grants: [v1Record] }],
    }, null, 2)}\n`, "utf8");

    const file = createConsentFile({ stateDir: dir, log: noopLog });
    const snapshot = await file.load();
    assert.equal(snapshot.state, "ready");
    if (snapshot.state === "ready") assert.match(snapshot.diagnostics.join("\n"), /grant #0 .*\(skipped\)/);
    const store = file.store("project-1");
    assert.equal(store.has("demo-agent", demoAgent), false, "v1 identities confer no trust");
    assert.deepEqual(store.grants(), []);

    store.grant("demo-agent", demoAgent);
    await store.flush();
    const document = await readDocument(dir);
    const record = document.records.find(entry => entry.projectId === "project-1");
    assert.ok(record);
    assert.ok(
      record.grants.some(grant => JSON.stringify(grant) === JSON.stringify(v1Record)),
      "the v1 grant is preserved verbatim",
    );
    assert.equal(record.grants.length, 2, "the new v2 grant joins the preserved v1 grant");
  });

  it("revoke removes exactly one tuple durably; unrelated grants survive", async () => {
    const dir = await stateDir();
    const first = createConsentFile({ stateDir: dir, log: noopLog });
    await first.load();
    const store = first.store("project-1");
    store.grant("demo-agent", demoAgent);
    store.grant("demo-agent", other);
    store.grant("other-agent", demoAgent);
    await store.flush();

    store.revoke("demo-agent", demoAgent);
    await store.flush();
    assert.equal(store.has("demo-agent", demoAgent), false);
    assert.equal(store.has("demo-agent", other), true);
    assert.equal(store.has("other-agent", demoAgent), true);

    const restarted = createConsentFile({ stateDir: dir, log: noopLog });
    await restarted.load();
    const view = restarted.store("project-1");
    assert.equal(view.has("demo-agent", demoAgent), false, "the revocation is durable");
    assert.equal(view.has("demo-agent", other), true);

    // Re-adding the same agent definition after revoke asks again (fresh grant).
    view.revoke("demo-agent", other);
    await view.flush();
    assert.equal(view.has("demo-agent", other), false);
  });

  it("re-granting the identical tuple is inert for the persisted document", async () => {
    const dir = await stateDir();
    const file = createConsentFile({ stateDir: dir, log: noopLog });
    await file.load();
    const store = file.store("project-1");
    store.grant("demo-agent", demoAgent);
    await store.flush();
    store.grant("demo-agent", demoAgent);
    await store.flush();

    const document = await readDocument(dir);
    const record = document.records.find(entry => entry.projectId === "project-1");
    assert.ok(record);
    assert.equal(record.grants.length, 1, "no duplicate persisted grant");
  });

  it("a malformed document is an explicit error, grants nothing and is never rewritten", async () => {
    const dir = await stateDir();
    await writeFile(join(dir, "consent.json"), "{not json", "utf8");
    const before = await readFile(join(dir, "consent.json"), "utf8");

    const file = createConsentFile({ stateDir: dir, log: noopLog });
    const snapshot = await file.load();
    assert.equal(snapshot.state, "error");
    if (snapshot.state === "error") assert.equal(snapshot.error.kind, "malformed");

    const store = file.store("project-1");
    store.grant("demo-agent", demoAgent);
    await assert.rejects(store.flush(), /unusable/);
    assert.equal(await readFile(join(dir, "consent.json"), "utf8"), before, "the corrupt file is preserved verbatim");
  });

  it("a future-version document is an explicit error, not empty", async () => {
    const dir = await stateDir();
    const document = `${JSON.stringify({ version: 2, records: [] }, null, 2)}\n`;
    await writeFile(join(dir, "consent.json"), document, "utf8");

    const file = createConsentFile({ stateDir: dir, log: noopLog });
    const snapshot = await file.load();
    assert.equal(snapshot.state, "error");
    if (snapshot.state === "error") assert.equal(snapshot.error.kind, "unsupported-version");
    assert.equal(await readFile(join(dir, "consent.json"), "utf8"), document);
  });

  it("an untrusted grant is skipped (raw preserved) and confers no trust", async () => {
    const dir = await stateDir();
    const trusted = {
      v: 2,
      agent: "demo-agent",
      command: "demo-agent",
      args: ["--acp"],
      envKeys: [],
      envDigest: EMPTY_ENV_DIGEST,
      grantedAt: new Date().toISOString(),
    };
    const legacy = "demo-agent:demo-agent:[\"--acp\"]";
    await writeFile(join(dir, "consent.json"), `${JSON.stringify({
      version: 1,
      records: [{ projectId: "project-1", grants: [trusted, legacy] }],
    }, null, 2)}\n`, "utf8");

    const file = createConsentFile({ stateDir: dir, log: noopLog });
    const snapshot = await file.load();
    assert.equal(snapshot.state, "ready");
    if (snapshot.state === "ready") assert.match(snapshot.diagnostics.join("\n"), /grant #1 .*\(skipped\)/);
    const store = file.store("project-1");
    assert.equal(store.has("demo-agent", demoAgent), true);
    assert.equal(store.grants().length, 1);
    assert.ok(store.grants().every(entry => parseTrustedIdentity(entry) !== null));

    store.grant("demo-agent", other);
    await store.flush();
    const document = await readDocument(dir);
    const record = document.records.find(entry => entry.projectId === "project-1");
    assert.ok(record);
    assert.ok(record.grants.includes(legacy), "the unrecognized grant is preserved raw");
  });
});

describe("consent durability through the standalone server", () => {
  it("loads persisted grants before listen and hands them to the runtime", async () => {
    const dir = await stateDir();
    const projectDir = await mkdtemp(join(tmpdir(), "acp-consent-project-"));
    const configPath = join(dir, "agents.json");

    const first = await startStandalone({ port: 0, config: { kind: "path", path: configPath }, stateDir: dir });
    let projectId: string;
    try {
      const selected = await first.server.projects.select(projectDir);
      assert.equal(selected.ok, true);
      if (!selected.ok) return;
      projectId = selected.projectId;
      first.server.projects.get(projectId)!.consent.grant("demo-agent", demoAgent);
      await first.server.projects.get(projectId)!.consent.flush();
    } finally {
      await first.dispose();
    }

    const second = await startStandalone({ port: 0, config: { kind: "path", path: configPath }, stateDir: dir });
    try {
      const selected = await second.server.projects.select(projectDir);
      assert.equal(selected.ok, true);
      if (!selected.ok) return;
      assert.equal(selected.projectId, projectId, "the persisted project identity is reused");
      assert.equal(second.server.projects.get(selected.projectId)!.consent.has("demo-agent", demoAgent), true);
    } finally {
      await second.dispose();
    }
  });

  it("a failed flush refuses the launch with an explicit outcome and spawns nothing", async () => {
    const dir = await stateDir();
    // A directory at the document path makes every read/write fail explicitly.
    await mkdir(join(dir, "consent.json"));
    const projectDir = await mkdtemp(join(tmpdir(), "acp-consent-project-"));
    const configPath = join(dir, "agents.json");
    await writeFile(configPath, JSON.stringify({ "demo-agent": demoAgent }), "utf8");
    const runtime = await startStandalone({ port: 0, config: { kind: "path", path: configPath }, stateDir: dir });
    try {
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
      const selection = await selected.json() as { projectId: string };

      const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/stream`, { headers: { origin, cookie } });
      const frames: Array<Record<string, unknown>> = [];
      const waitFor = (predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`timed out waiting for frame; saw ${JSON.stringify(frames)}`)), 5000);
          const check = (frame: Record<string, unknown>): void => {
            if (!predicate(frame)) return;
            clearTimeout(timer);
            ws.off("message", onMessage);
            resolve(frame);
          };
          const onMessage = (data: WebSocket.RawData): void => { check(JSON.parse(data.toString()) as Record<string, unknown>); };
          for (const frame of frames) check(frame);
          ws.on("message", onMessage);
        });
      ws.on("message", (data) => { frames.push(JSON.parse(data.toString()) as Record<string, unknown>); });
      try {
        await waitFor(frame => frame.type === "session/status");
        ws.send(JSON.stringify({ command: "welcome/click", projectId: selection.projectId, name: "demo-agent" }));
        // Consent identity changes are irrelevant here; the card carries the tuple.
        const card = await waitFor(frame => frame.t === "view" && frame.view === "consent");
        ws.send(JSON.stringify({ command: "consent/accept", projectId: selection.projectId, chatId: card.chatId }));
        const notice = await waitFor(frame => frame.t === "notice");
        assert.match(String(notice.text), /Consent could not be saved/);
        assert.match(String(notice.text), /launch was refused/);
        assert.equal(runtime.server.projects.get(selection.projectId)?.application(), undefined, "no chat was constructed");
        assert.equal(runtime.server.projects.get(selection.projectId)?.consent.has("demo-agent", demoAgent), false, "the consent is withdrawn");
      } finally {
        ws.terminate();
      }
    } finally {
      await runtime.dispose();
    }
  });
});

describe("consent.json write failure", () => {
  it("retries a failed write on the next flush once the disk is usable again", async () => {
    const root = await stateDir();
    const dir = join(root, "state");
    const file = createConsentFile({ stateDir: dir, log: noopLog });
    await file.load();
    await writeFile(dir, "a file where the state directory belongs");
    const store = file.store("project-1");
    store.grant("demo-agent", demoAgent);
    await assert.rejects(store.flush());
    await rm(dir);
    await store.flush();
    assert.equal((await readDocument(dir)).records[0]!.grants.length, 1);
  });
});
