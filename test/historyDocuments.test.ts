// 57-01 (HIST-01, T-57-01/T-57-02/T-57-03): the project-keyed documents are
// versioned, isolated, capped, debounced, atomic under concurrent writers,
// defect-safe and free of secrets. Real temp state roots; every root is removed
// in finally. The shipped stores are exercised through the document adapter.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, access, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHistoryDocuments, type HistoryDocuments } from "../src/server/historyDocuments.js";
import type { HistoryTimer } from "../src/chat/historyStore.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


const CAP = 120;
const MAX = 50;

async function tempRoot(label: string): Promise<{ root: string; stateDir: string }> {
  const root = await mkdtemp(join(tmpdir(), `acp-history-docs-${label}-`));
  return { root, stateDir: join(root, "state") };
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

type ManualHistoryTimer = {
  timer: HistoryTimer;
  fire(): void;
  scheduled(): number;
};

function manualHistoryTimer(): ManualHistoryTimer {
  const pending: Array<{ handle: object; run: () => void }> = [];
  return {
    timer: {
      start(run) {
        const handle = { id: pending.length + 1, unref: () => {} };
        pending.push({ handle, run });
        return handle as unknown as NodeJS.Timeout;
      },
      clear(handle) {
        const index = pending.findIndex((entry) => entry.handle === (handle as unknown as object));
        if (index >= 0) pending.splice(index, 1);
      },
    },
    fire() {
      const all = [...pending];
      pending.length = 0;
      for (const entry of all) entry.run();
    },
    scheduled: () => pending.length,
  };
}

function projectSlice(document: Record<string, unknown>, projectId: string): Record<string, unknown> {
  return (document.projects as Record<string, Record<string, unknown>>)[projectId]!;
}

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return out;
  }
  if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
  return out;
}

function collectKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out);
    return out;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      out.push(key);
      collectKeys(item, out);
    }
  }
  return out;
}

describe("historyDocuments: durable project-keyed documents (HIST-01)", function () {
  this.timeout(60_000);

  it("missing files: load resolves ready, creates no file and every store reads empty", async () => {
    const { root, stateDir } = await tempRoot("missing");
    const logs: string[] = [];
    const docs = createHistoryDocuments({ stateDir, log: collectLog((line) => logs.push(line)) });
    try {
      await docs.load();
      assert.deepEqual(docs.state(), {
        history: { kind: "ready" },
        capabilities: { kind: "ready" },
        options: { kind: "ready" },
        commands: { kind: "ready" },
        prompts: { kind: "ready" },
      });
      const stores = docs.forProject("proj");
      assert.deepEqual(stores.history.entriesFor("agent", "/cwd"), []);
      assert.equal(stores.capabilities.get("agent"), undefined);
      assert.equal(stores.options.get("agent"), undefined);
      assert.equal(stores.commands.get("agent"), undefined);
      assert.equal(await exists(join(stateDir, "history.json")), false, "load never creates a file");
      assert.deepEqual(logs, []);
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("round trip: writes the documented shapes and a fresh document layer reads them back", async () => {
    const { root, stateDir } = await tempRoot("roundtrip");
    const docs = createHistoryDocuments({ stateDir, log: noopLog });
    try {
      await docs.load();
      const a = docs.forProject("A");
      a.recorder.onSessionNew("agent", "/cwd", "s1", "first prompt");
      a.capabilities.update("agent", { sessionList: true, loadSession: true, sessionResume: false });
      a.options.update("agent", { source: "modes", currentId: "ask", available: [{ id: "ask", name: "Ask" }] });
      a.commands.update("agent", [{ name: "deploy", description: "Deploy the app" }]);
      await a.flush();

      const history = await readJson(join(stateDir, "history.json"));
      assert.equal(history.version, 1);
      const historySlice = projectSlice(history, "A");
      assert.equal(historySlice.version, 1);
      const entries = (historySlice.agents as Record<string, Array<Record<string, unknown>>>).agent!;
      assert.equal(entries.length, 1);
      assert.equal(entries[0]!.agentName, undefined, "agentName is the key");
      assert.equal(entries[0]!.firstPrompt, "first prompt");

      const caps = await readJson(join(stateDir, "session-capabilities.json"));
      assert.deepEqual(projectSlice(caps, "A"), {
        version: 2,
        agents: { agent: { sessionList: true, loadSession: true, sessionResume: false } },
      });
      const options = await readJson(join(stateDir, "session-options.json"));
      assert.deepEqual(projectSlice(options, "A"), {
        version: 2,
        agents: { agent: { fingerprint: null, view: { source: "modes", currentId: "ask", available: [{ id: "ask", name: "Ask" }] } } },
      });
      const commands = await readJson(join(stateDir, "session-commands.json"));
      assert.deepEqual(projectSlice(commands, "A"), {
        version: 1,
        agents: { agent: [{ name: "deploy", description: "Deploy the app" }] },
      });

      const fresh = createHistoryDocuments({ stateDir, log: noopLog });
      await fresh.load();
      const freshA = fresh.forProject("A");
      const restored = freshA.history.entriesFor("agent", "/cwd");
      assert.equal(restored.length, 1);
      assert.equal(restored[0]!.agentName, "agent", "agentName is re-attached on read");
      assert.equal(restored[0]!.firstPrompt, "first prompt");
      assert.deepEqual(freshA.capabilities.get("agent"), { sessionList: true, loadSession: true, sessionResume: false });
      assert.deepEqual(freshA.options.get("agent"), { source: "modes", currentId: "ask", available: [{ id: "ask", name: "Ask" }] });
      assert.deepEqual(freshA.commands.get("agent"), [{ name: "deploy", description: "Deploy the app" }]);
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("isolation: project B never sees or alters project A's slice", async () => {
    const { root, stateDir } = await tempRoot("isolation");
    const docs = createHistoryDocuments({ stateDir, log: noopLog });
    try {
      await docs.load();
      const a = docs.forProject("A");
      a.recorder.onSessionNew("agent", "/cwd", "a-session", "a prompt");
      a.capabilities.update("agent", { sessionList: true, loadSession: false, sessionResume: false });
      await a.flush();
      const before = await readFile(join(stateDir, "history.json"), "utf8");
      const beforeCaps = await readFile(join(stateDir, "session-capabilities.json"), "utf8");

      const b = docs.forProject("B");
      b.recorder.onSessionNew("agent", "/cwd", "b-session", "b prompt");
      b.capabilities.update("agent", { sessionList: false, loadSession: true, sessionResume: true });
      await b.flush();

      const after = await readJson(join(stateDir, "history.json"));
      const afterCaps = await readJson(join(stateDir, "session-capabilities.json"));
      assert.deepEqual(projectSlice(after, "A"), projectSlice(JSON.parse(before) as Record<string, unknown>, "A"));
      assert.deepEqual(projectSlice(afterCaps, "A"), projectSlice(JSON.parse(beforeCaps) as Record<string, unknown>, "A"));
      assert.equal(a.history.entriesFor("agent", "/cwd").some((entry) => entry.sessionId === "b-session"), false);
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("caps: 50 entries per agent, 120-code-unit strings on write and read, own-key __proto__", async () => {
    const { root, stateDir } = await tempRoot("caps");
    const docs = createHistoryDocuments({ stateDir, log: noopLog });
    try {
      await docs.load();
      const a = docs.forProject("A");
      const long = "x".repeat(300);
      for (let index = 0; index < 60; index++) {
        a.recorder.onSessionNew("agent", "/cwd", `s-${index}`, `${long}${index}`);
        a.recorder.onTitle("agent", "/cwd", `s-${index}`, long);
      }
      a.recorder.onSessionNew("__proto__", "/cwd", "proto-session", "proto prompt");
      await a.flush();

      const history = await readJson(join(stateDir, "history.json"));
      const agents = (projectSlice(history, "A").agents) as Record<string, Array<{ title?: string; firstPrompt?: string }>>;
      assert.equal(agents.agent!.length, MAX, "oldest dropped");
      for (const entry of agents.agent!) {
        assert.equal(entry.firstPrompt!.length, CAP);
        assert.equal(entry.title!.length, CAP);
      }
      assert.equal(Object.hasOwn(agents, "__proto__"), true, "prototype-named agent is an own key");
      assert.equal(({} as Record<string, unknown>).polluted, undefined);

      // Hostile on-disk strings are re-capped at the read boundary.
      const hostile = {
        version: 1,
        projects: {
          H: { version: 1, agents: { agent: [{ cwd: "/cwd", sessionId: "s", title: "y".repeat(200), firstPrompt: "z".repeat(200), createdAt: 1, lastActiveAt: 1 }] } },
        },
      };
      await mkdir(stateDir, { recursive: true });
      await writeFile(join(stateDir, "history.json"), JSON.stringify(hostile));
      const hostileDocs = createHistoryDocuments({ stateDir, log: noopLog });
      await hostileDocs.load();
      const entry = hostileDocs.forProject("H").history.entriesFor("agent", "/cwd")[0]!;
      assert.equal(entry.title!.length, CAP);
      assert.equal(entry.firstPrompt!.length, CAP);
      const protoDocs = docs.forProject("A").history.entriesFor("__proto__", "/cwd");
      assert.equal(protoDocs.length, 1);
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("debounce: five upserts in one window schedule one write; flush/dispose writes immediately", async () => {
    const { root, stateDir } = await tempRoot("debounce");
    const manual = manualHistoryTimer();
    const docs = createHistoryDocuments({ stateDir, log: noopLog, timerFactory: () => manual.timer });
    try {
      await docs.load();
      const a = docs.forProject("A");
      for (let index = 0; index < 5; index++) a.recorder.onSessionNew("agent", "/cwd", `s-${index}`, `p-${index}`);
      assert.equal(manual.scheduled(), 1, "one trailing timer for many events");
      assert.equal(await exists(join(stateDir, "history.json")), false, "nothing written before the timer fires");
      manual.fire();
      await docs.flush();
      const history = await readJson(join(stateDir, "history.json"));
      assert.equal(((projectSlice(history, "A").agents) as Record<string, unknown[]>).agent!.length, 5);

      // A pending debounce is flushed by dispose/flush, not only by the timer.
      {
        const pendingRoot = await mkdtemp(join(tmpdir(), "acp-history-docs-pending-"));
        try {
          const pendingTimer = manualHistoryTimer();
          const pendingDocs = createHistoryDocuments({ stateDir: join(pendingRoot, "state"), log: noopLog, timerFactory: () => pendingTimer.timer });
          await pendingDocs.load();
          pendingDocs.forProject("A").recorder.onSessionNew("agent", "/cwd", "s", "prompt");
          await pendingDocs.forProject("A").flush();
          assert.equal(await exists(join(pendingRoot, "state", "history.json")), true, "flush writes the pending entry");
        } finally {
          await rm(pendingRoot, { recursive: true, force: true });
        }
      }
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("concurrency: interleaved project writers leave a parseable document with both slices", async () => {
    const { root, stateDir } = await tempRoot("concurrency");
    const docs = createHistoryDocuments({ stateDir, log: noopLog });
    try {
      await docs.load();
      const a = docs.forProject("A");
      const b = docs.forProject("B");
      for (let index = 0; index < 20; index++) {
        a.capabilities.update("agent", { sessionList: index % 2 === 0, loadSession: true, sessionResume: false });
        b.capabilities.update("agent", { sessionList: index % 2 === 1, loadSession: false, sessionResume: true });
      }
      // Drain each versioned writer before the document queue (the writer
      // resolves its own FIFO tail asynchronously into the document tail).
      await a.flush();
      await b.flush();
      await docs.flush();
      const onDisk = await readJson(join(stateDir, "session-capabilities.json"));
      assert.deepEqual(projectSlice(onDisk, "A"), {
        version: 2,
        agents: { agent: { sessionList: false, loadSession: true, sessionResume: false } },
      });
      assert.deepEqual(projectSlice(onDisk, "B"), {
        version: 2,
        agents: { agent: { sessionList: true, loadSession: false, sessionResume: true } },
      });
      assert.equal((onDisk.projects as Record<string, unknown>).A !== undefined, true);
    } finally {
      await docs.forProject("A").flush().catch(() => {});
      await docs.forProject("B").flush().catch(() => {});
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("defects: malformed or unsupported documents start empty and refuse every write", async () => {
    const variants: Array<{ name: string; content: string }> = [
      { name: "malformed-json", content: "not json at all" },
      { name: "non-object-root", content: "[]" },
      { name: "unsupported-version", content: JSON.stringify({ version: 2, projects: {} }) },
      { name: "non-object-projects", content: JSON.stringify({ version: 1, projects: [] }) },
    ];
    for (const variant of variants) {
      const { root, stateDir } = await tempRoot(`defect-${variant.name}`);
      try {
        await mkdir(stateDir, { recursive: true });
        const path = join(stateDir, "history.json");
        await writeFile(path, variant.content);
        const logs: string[] = [];
        const docs = createHistoryDocuments({ stateDir, log: collectLog((line) => logs.push(line)) });
        await docs.load();
        assert.equal((docs.state().history as { kind: string }).kind, "error", variant.name);
        const stores = docs.forProject("A");
        assert.deepEqual(stores.history.entriesFor("agent", "/cwd"), []);
        stores.recorder.onSessionNew("agent", "/cwd", "s", "prompt");
        stores.capabilities.update("agent", { sessionList: true, loadSession: true, sessionResume: true });
        await docs.flush();
        assert.equal(await readFile(path, "utf8"), variant.content, `${variant.name}: refused write leaves the file byte-identical`);
        assert.equal(logs.length, 1, "one diagnostic per document");
        assert.equal(logs[0]!.includes(variant.content), false, "diagnostic never carries document content");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it("path fault keeps the projection answerable and refuses writes", async () => {
    const { root, stateDir } = await tempRoot("path-fault");
    try {
      // A directory where the history file should be is a read fault, not ENOENT.
      await mkdir(join(stateDir, "history.json"), { recursive: true });
      const logs: string[] = [];
      const docs = createHistoryDocuments({ stateDir, log: collectLog((line) => logs.push(line)) });
      await docs.load();
      assert.equal((docs.state().history as { kind: string }).kind, "error");
      const stores = docs.forProject("A");
      assert.deepEqual(stores.history.entriesFor("agent", "/cwd"), []);
      stores.recorder.onSessionNew("agent", "/cwd", "s", "prompt");
      await docs.flush();
      assert.equal(logs.length >= 1, true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("no secrets: no env value, long text or forbidden field ever reaches a document", async () => {
    const { root, stateDir } = await tempRoot("secrets");
    const secret = `SECRET_${Date.now()}_${"q".repeat(24)}`;
    process.env.ACP_HISTORY_TEST_SECRET = secret;
    const docs = createHistoryDocuments({ stateDir, log: noopLog });
    try {
      await docs.load();
      const longPrompt = "p".repeat(5000);
      const a = docs.forProject("A");
      a.recorder.onSessionNew("agent", "/cwd", "s1", longPrompt);
      a.recorder.onTitle("agent", "/cwd", "s1", longPrompt);
      a.capabilities.update("agent", { sessionList: true, loadSession: true, sessionResume: true });
      a.options.update("agent", { source: "configOptions", options: [{ id: "model", name: "Model", currentValue: "default", values: [{ value: "default", label: "Default" }] }] });
      a.commands.update("agent", [{ name: "deploy", description: "Deploy the app" }]);
      await a.flush();

      for (const file of ["history.json", "session-capabilities.json", "session-options.json", "session-commands.json"]) {
        const raw = await readFile(join(stateDir, file), "utf8");
        assert.equal(raw.includes(secret), false, `${file} never holds an env value`);
        assert.equal(raw.includes(longPrompt), false, `${file} never holds the full prompt`);
        const parsed = JSON.parse(raw) as unknown;
        for (const text of collectStrings(parsed)) {
          assert.equal(text.length <= CAP, true, `${file} string exceeds ${CAP} code units`);
        }
        const keys = collectKeys(parsed);
        for (const forbidden of ["transcript", "message", "env", "token", "operationId", "draft", "bytes"]) {
          assert.equal(keys.includes(forbidden), false, `${file} has no ${forbidden} field`);
        }
      }
    } finally {
      delete process.env.ACP_HISTORY_TEST_SECRET;
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("options: a snapshot is visible only while the catalog reports the fingerprint it was written under", async () => {
    const { root, stateDir } = await tempRoot("options-fingerprint");
    const fingerprints: Record<string, string | undefined> = { agent: "A", other: undefined };
    const fingerprintFor = (projectId: string, agentName: string) => projectId === "A" ? fingerprints[agentName] : undefined;
    const docs = createHistoryDocuments({ stateDir, log: noopLog, fingerprintFor });
    const view = { source: "configOptions" as const, options: [{ id: "model", name: "Model", currentValue: "default", values: [{ value: "default", label: "Default" }] }] };
    try {
      await docs.load();
      const a = docs.forProject("A");
      a.options.update("agent", view);
      assert.deepEqual(a.options.get("agent"), view, "same fingerprint → the view");
      fingerprints.agent = "B";
      assert.equal(a.options.get("agent"), undefined, "definition changed → stale snapshot hidden");
      fingerprints.agent = "A";
      assert.deepEqual(a.options.get("agent"), view, "changing back restores it without a rewrite");
      a.options.update("other", view);
      assert.equal(a.options.get("other"), undefined, "an agent the catalog cannot fingerprint never reads back");
      assert.equal(docs.forProject("B").options.get("agent"), undefined, "the resolver is project-scoped");

      // The stamp survives the document layer (once the write has landed).
      await a.flush();
      const fresh = createHistoryDocuments({ stateDir, log: noopLog, fingerprintFor });
      await fresh.load();
      assert.deepEqual(fresh.forProject("A").options.get("agent"), view);
      fingerprints.agent = "B";
      assert.equal(fresh.forProject("A").options.get("agent"), undefined);
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("idempotency: repeating the same writes leaves each document unchanged", async () => {
    const { root, stateDir } = await tempRoot("idempotency");
    const docs = createHistoryDocuments({ stateDir, log: noopLog });
    try {
      await docs.load();
      const a = docs.forProject("A");
      const caps = { sessionList: true, loadSession: false, sessionResume: true };
      const view = { source: "modes" as const, currentId: null, available: [{ id: "ask", name: "Ask" }] };
      a.recorder.onSessionNew("agent", "/cwd", "s1", "prompt");
      a.capabilities.update("agent", caps);
      a.options.update("agent", view);
      a.commands.update("agent", [{ name: "deploy", description: "Deploy" }]);
      await a.flush();
      const first = {
        history: await readJson(join(stateDir, "history.json")),
        capabilities: await readJson(join(stateDir, "session-capabilities.json")),
        options: await readJson(join(stateDir, "session-options.json")),
        commands: await readJson(join(stateDir, "session-commands.json")),
      };

      a.recorder.onSessionNew("agent", "/cwd", "s1", "prompt");
      a.capabilities.update("agent", caps);
      a.options.update("agent", view);
      a.commands.update("agent", [{ name: "deploy", description: "Deploy" }]);
      await a.flush();
      const second = {
        history: await readJson(join(stateDir, "history.json")),
        capabilities: await readJson(join(stateDir, "session-capabilities.json")),
        options: await readJson(join(stateDir, "session-options.json")),
        commands: await readJson(join(stateDir, "session-commands.json")),
      };

      const stripActivity = (value: unknown): unknown => {
        const cloned = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
        const agents = (projectSlice(cloned, "A").agents ?? {}) as Record<string, Array<Record<string, unknown>>>;
        for (const list of Object.values(agents)) for (const entry of list) delete entry.lastActiveAt;
        return cloned;
      };
      assert.deepEqual(stripActivity(second.history), stripActivity(first.history));
      assert.deepEqual(second.capabilities, first.capabilities);
      assert.deepEqual(second.options, first.options);
      assert.deepEqual(second.commands, first.commands);
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("dropProject: removes one project's slice from every document, leaving others untouched", async () => {
    const { root, stateDir } = await tempRoot("drop");
    const docs = createHistoryDocuments({ stateDir, log: noopLog });
    try {
      await docs.load();
      const a = docs.forProject("A");
      const b = docs.forProject("B");
      a.recorder.onSessionNew("agent", "/a", "a-s", "a prompt");
      a.capabilities.update("agent", { sessionList: true, loadSession: true, sessionResume: true });
      a.options.update("agent", { source: "modes", currentId: null, available: [{ id: "ask", name: "Ask" }] });
      a.commands.update("agent", [{ name: "deploy", description: "Deploy A" }]);
      b.recorder.onSessionNew("agent", "/b", "b-s", "b prompt");
      b.capabilities.update("agent", { sessionList: false, loadSession: true, sessionResume: false });
      b.options.update("agent", { source: "configOptions", options: [{ id: "m", name: "M", currentValue: "d", values: [{ value: "d", label: "D" }] }] });
      b.commands.update("agent", [{ name: "review", description: "Review B" }]);
      await a.flush();
      await b.flush();

      const beforeB = {
        history: projectSlice(await readJson(join(stateDir, "history.json")), "B"),
        capabilities: projectSlice(await readJson(join(stateDir, "session-capabilities.json")), "B"),
        options: projectSlice(await readJson(join(stateDir, "session-options.json")), "B"),
        commands: projectSlice(await readJson(join(stateDir, "session-commands.json")), "B"),
      };

      docs.dropProject("A");
      await docs.flush();

      const history = await readJson(join(stateDir, "history.json"));
      const capabilities = await readJson(join(stateDir, "session-capabilities.json"));
      const options = await readJson(join(stateDir, "session-options.json"));
      const commands = await readJson(join(stateDir, "session-commands.json"));
      for (const document of [history, capabilities, options, commands]) {
        assert.equal(Object.hasOwn(document.projects as object, "A"), false, "A dropped from every document");
      }
      assert.deepEqual(projectSlice(history, "B"), beforeB.history);
      assert.deepEqual(projectSlice(capabilities, "B"), beforeB.capabilities);
      assert.deepEqual(projectSlice(options, "B"), beforeB.options);
      assert.deepEqual(projectSlice(commands, "B"), beforeB.commands);

      const freshA = docs.forProject("A");
      assert.deepEqual(freshA.history.entriesFor("agent", "/a"), []);
      assert.equal(freshA.capabilities.get("agent"), undefined);
      assert.equal(freshA.commands.get("agent"), undefined);

      // Dropping an unknown project is a no-op that writes nothing.
      const unchanged = await readFile(join(stateDir, "history.json"), "utf8");
      docs.dropProject("does-not-exist");
      await docs.flush();
      assert.equal(await readFile(join(stateDir, "history.json"), "utf8"), unchanged);
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reconcile: a pruning sweep notifies the project's change listeners once, a no-op sweep never does (57 WR-01)", async () => {
    const { root, stateDir } = await tempRoot("reconcile-notify");
    const docs = createHistoryDocuments({ stateDir, log: noopLog });
    try {
      await docs.load();
      const a = docs.forProject("A");
      a.recorder.onSessionNew("agent", "/cwd", "keep", "prompt");
      a.recorder.onSessionNew("agent", "/cwd", "gone", "prompt");
      let notifications = 0;
      a.onChange(() => { notifications += 1; });
      const input = {
        agentName: "agent",
        cwd: "/cwd",
        sessions: [{ sessionId: "keep" }],
        complete: true,
        cwdFiltered: true,
        errorFree: true,
      };
      assert.equal(a.reconcile(input), 1, "one local row was pruned");
      assert.equal(notifications, 1, "the prune notified once");
      assert.deepEqual(a.history.entriesFor("agent", "/cwd").map(entry => entry.sessionId), ["keep"]);
      assert.equal(a.reconcile(input), 0, "nothing left to prune");
      assert.equal(notifications, 1, "a no-op sweep does not notify");
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("onChange: notifies once per write, honours unsubscribe and survives a throwing listener", async () => {
    const { root, stateDir } = await tempRoot("onchange");
    const docs = createHistoryDocuments({ stateDir, log: noopLog });
    try {
      await docs.load();
      const a = docs.forProject("A");
      let notifications = 0;
      const unsubscribe = a.onChange(() => { notifications += 1; });
      a.recorder.onSessionNew("agent", "/cwd", "s", "prompt");
      assert.equal(notifications, 1, "recorder write notifies once");
      a.capabilities.update("agent", { sessionList: true, loadSession: true, sessionResume: true });
      assert.equal(notifications, 2, "capability update notifies once");
      a.options.update("agent", { source: "modes", currentId: null, available: [] });
      assert.equal(notifications, 3, "options update notifies once");
      a.recorder.forget!("agent", "/cwd", "s");
      assert.equal(notifications, 4, "forget notifies once");
      unsubscribe();
      a.capabilities.update("agent", { sessionList: false, loadSession: true, sessionResume: false });
      assert.equal(notifications, 4, "unsubscribed listener is not called");

      let afterThrow = 0;
      a.onChange(() => { throw new Error("listener boom"); });
      a.onChange(() => { afterThrow += 1; });
      a.capabilities.update("agent", { sessionList: true, loadSession: true, sessionResume: true });
      assert.equal(afterThrow, 1, "a throwing listener does not starve the others");
      await a.flush();
      const capabilities = await readJson(join(stateDir, "session-capabilities.json"));
      assert.deepEqual(
        (projectSlice(capabilities, "A").agents as Record<string, unknown>).agent,
        { sessionList: true, loadSession: true, sessionResume: true },
        "the write still landed",
      );
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("flush is idempotent: a second flush with nothing changed writes nothing new", async () => {
    const { root, stateDir } = await tempRoot("idempotent-flush");
    const docs = createHistoryDocuments({ stateDir, log: noopLog });
    try {
      await docs.load();
      const a = docs.forProject("A");
      a.recorder.onSessionNew("agent", "/cwd", "s", "prompt");
      a.capabilities.update("agent", { sessionList: true, loadSession: true, sessionResume: true });
      await a.flush();
      const before = await readFile(join(stateDir, "history.json"), "utf8");
      await a.flush();
      await docs.flush();
      assert.equal(await readFile(join(stateDir, "history.json"), "utf8"), before);
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("dropProject: reports a failed durable drop instead of resolving silently (57 IN-03)", async () => {
    const { root, stateDir } = await tempRoot("drop-failed");
    const logs: string[] = [];
    const docs = createHistoryDocuments({ stateDir, log: collectLog((line) => logs.push(line)) });
    try {
      await docs.load();
      const a = docs.forProject("A");
      a.recorder.onSessionNew("agent", "/cwd", "s", "prompt");
      a.capabilities.update("agent", { sessionList: true, loadSession: true, sessionResume: false });
      await a.flush();
      await chmod(stateDir, 0o555);
      let failed: { ok: boolean; failed: string[] };
      try {
        failed = await docs.dropProject("A");
      } finally {
        await chmod(stateDir, 0o755);
      }
      assert.equal(failed.ok, false, "the caller learns the durable drop did not land");
      assert.deepEqual([...failed.failed].sort(), ["history.json", "session-capabilities.json"]);
      assert.ok(logs.some(line => line.includes("drop failed")), "the failure is still logged");

      const b = docs.forProject("B");
      b.recorder.onSessionNew("agent", "/cwd", "t", "prompt");
      await b.flush();
      assert.deepEqual(await docs.dropProject("B"), { ok: true, failed: [] }, "a clean drop reports ok");
      assert.deepEqual(await docs.dropProject("never-seen"), { ok: true, failed: [] }, "an unknown project is a clean no-op");
    } finally {
      await chmod(stateDir, 0o755).catch(() => {});
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("dropProject: a pending debounced write cannot resurrect the dropped slice", async () => {
    const { root, stateDir } = await tempRoot("drop-pending");
    const manual = manualHistoryTimer();
    const docs = createHistoryDocuments({ stateDir, log: noopLog, timerFactory: () => manual.timer });
    try {
      await docs.load();
      const a = docs.forProject("A");
      a.recorder.onSessionNew("agent", "/cwd", "s", "prompt");
      assert.equal(manual.scheduled(), 1, "a debounced history write is pending");
      docs.dropProject("A");
      manual.fire();
      await docs.flush();
      // The stale store's pending write is refused, so no document is created.
      assert.equal(await exists(join(stateDir, "history.json")), false, "the dropped slice stays gone");
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("historyDocuments: dropped project stores (57-09)", function () {
  it("a stale store cannot resurrect the dropped slice in memory or on disk", async () => {
    const { root, stateDir } = await tempRoot("stale-store");
    const logs: string[] = [];
    const docs = createHistoryDocuments({ stateDir, log: collectLog((line) => logs.push(line)) });
    try {
      await docs.load();
      const stale = docs.forProject("A");
      stale.recorder.onSessionNew("agent", "/a", "a-1", "first prompt");
      stale.capabilities.update("agent", { sessionList: true, loadSession: true, sessionResume: false });
      stale.options.update("agent", { source: "modes", currentId: null, available: [{ id: "ask", name: "Ask" }] });
      stale.commands.update("agent", [{ name: "deploy", description: "Deploy" }]);
      await stale.flush();

      docs.dropProject("A");
      await docs.flush();

      // The stale store still writes its old epoch: every write is refused.
      stale.recorder.onSessionNew("agent", "/a", "a-2", "second prompt");
      stale.capabilities.update("agent", { sessionList: false, loadSession: true, sessionResume: true });
      stale.options.update("agent", { source: "configOptions", options: [{ id: "m", name: "M", currentValue: "d", values: [{ value: "d", label: "D" }] }] });
      stale.commands.update("agent", [{ name: "review", description: "Review" }]);
      await stale.flush();

      for (const file of ["history.json", "session-capabilities.json", "session-options.json", "session-commands.json"]) {
        const document = await readJson(join(stateDir, file));
        assert.equal(Object.hasOwn(document.projects as object, "A"), false, `${file} has no resurrected slice`);
      }

      const fresh = docs.forProject("A");
      assert.notEqual(fresh, stale, "a fresh store set is minted after the drop");
      assert.deepEqual(fresh.history.snapshot(), [], "fresh history is empty");
      assert.equal(fresh.capabilities.get("agent"), undefined, "fresh capabilities are empty");
      assert.equal(fresh.options.get("agent"), undefined, "fresh options are empty");
      assert.equal(fresh.commands.get("agent"), undefined, "fresh commands are empty");
      assert.equal(logs.filter(line => line.includes("ignored")).length, 1, "the drop is logged exactly once");
    } finally {
      await docs.flush().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});
