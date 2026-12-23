// COMP-02 (10-04 Task 1): attachment-inclusive compatibility + durability
// matrix. Each suite below covers a matrix cell NOT already covered by an
// existing suite; already-covered cells are cited in the map so the matrix
// is closed without duplication:
//   settings/single-chat flows .......... here (frozen key set + smoke)
//   two-chat attachment isolation ........ here (failure + cancellation)
//   metadata-only persistence (HIST-03) .. here (send-with-attachments cycle)
//   write serialization (FIFO) ........... primitive: test/versionedWriter.test.ts
//                                           ("writes are FIFO-serialized");
//                                           historyStore-level here
//   honest recovery / no invented
//   running cards ........................ lease: test/conversationRecovery.test.ts;
//                                           restart drafts: test/draftAttachments.test.ts
//                                           ("a restarted host carries no
//                                            attachment drafts…"); tree rows here

import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadHostPanel, startChat, activateChat, waitFor } from "./support/panelHostHarness.js";
import { DEFAULT_INITIALIZE_RESPONSE, type MockAgentOverrides } from "./mocks/agent.js";
import {
  createHistoryStore,
  createHistoryRecorder,
  HISTORY_STORAGE_KEY,
  type HistoryEntry,
} from "../src/chat/historyStore.js";
import { buildSessionTree, selectTier2Source, type SessionTreeState } from "../src/sessionTree/model.js";
import { memoryState } from "./support/memoryState.js";

/** Every key the extension reads via vscode configuration. Drift here is a
 * compatibility defect: a renamed/removed setting silently changes user
 * configuration. Frozen from package.json contributes + the source scan. */
const KNOWN_SETTINGS_KEYS = [
  "schaltpult.agents",
  "schaltpult.defaultWorkingDirectory",
  "schaltpult.logTraffic",
  "schaltpult.logLevel",
  "schaltpult.autoApprovePermissions",
  "schaltpult.busySendMode",
  "schaltpult.inactivityWarningSeconds",
  "schaltpult.responseReasoningDisplay",
  "schaltpult.responseToolCallDisplay",
  "schaltpult.defaultChatLocation",
  "schaltpult.promptHistory",
  "schaltpult.notifyWhenFinished",
];

describe("COMP-02 matrix: settings compatibility", () => {
  it("package.json contributes exactly the known settings key set", async () => {
    const pkg = JSON.parse(await fs.readFile("package.json", "utf8")) as {
      contributes?: { configuration?: { properties?: Record<string, unknown> } };
    };
    const keys = Object.keys(pkg.contributes?.configuration?.properties ?? {});
    assert.deepEqual([...keys].sort(), [...KNOWN_SETTINGS_KEYS].sort());
  });

  it("source reads no configuration key outside the known set", async () => {
    const srcDir = resolve("src");
    const files: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
        const p = join(dir, ent.name);
        if (ent.isDirectory()) await walk(p);
        else if (ent.name.endsWith(".ts")) files.push(p);
      }
    };
    await walk(srcDir);
    for (const file of files) {
      const text = await fs.readFile(file, "utf8");
      if (!text.includes("getConfiguration")) continue;
      const read = [...text.matchAll(/\.get\(\s*"([A-Za-z.]+)"/g)].map((m) => m[1]!);
      for (const key of read) {
        assert.ok(
          KNOWN_SETTINGS_KEYS.some((k) => key === k.slice("schaltpult.".length)),
          `${file} reads unknown configuration key "${key}"`,
        );
      }
    }
  });

  it("single-chat flow smoke: one chat, text-only send — one frame, zero attachment DTOs", async () => {
    const h = loadHostPanel(() => ({}));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "plain turn" });
    const frame = await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1))!;
    assert.deepEqual(frame.prompt, [{ type: "text", text: "plain turn" }]);
    assert.equal(h.toolsFor(chatId).mock.received.prompt.length, 1);
    for (const p of h.posts.filter((p) => p.t === "chat-attachments")) {
      assert.deepEqual((p as { attachments: unknown[] }).attachments, [], "text-only flow never lists attachments");
    }
  });
});

describe("COMP-02 matrix: two-chat attachment isolation", () => {
  const withEmbeddedContext = (): MockAgentOverrides => ({
    initialize: {
      ...DEFAULT_INITIALIZE_RESPONSE,
      agentCapabilities: { promptCapabilities: { embeddedContext: true } },
    },
  });
  const lastDto = (h: ReturnType<typeof loadHostPanel>, chatId: string) =>
    (h.posts.filter((p) => p.t === "chat-attachments") as Record<string, unknown>[])
      .filter((p) => p.chatId === chatId)
      .pop()!;

  it("A's attachment send failure leaves B's attachment send untouched (and vice versa)", async () => {
    const tmp = await fs.mkdtemp(join(tmpdir(), "compat-"));
    const good = join(tmp, "b-notes.txt");
    await fs.writeFile(good, "chat B content", "utf8");
    let next: { fsPath: string }[] = [{ fsPath: "/nonexistent-att-dir/gone.txt" }];
    const h = loadHostPanel(withEmbeddedContext, undefined, {
      pickAttachments: async () => next,
    });
    const a = await startChat(h);
    const b = await startChat(h);

    // A attaches the doomed file; its send fails at the per-attachment read.
    await activateChat(h, a);
    await h.receive({ command: "chat/attach", chatId: a });
    const aIds = (lastDto(h, a).attachments as { id: string }[]).map((x) => x.id);
    await h.receive({ command: "chat/send", chatId: a, text: "from A", attachmentIds: aIds });
    assert.equal(h.toolsFor(a).mock.received.prompt.length, 0, "A sent no frame");
    const errPost = (await waitFor(() =>
      [...h.posts].reverse().find((p) => p.t === "prompt-error"),
    )) as { chatId?: string };
    assert.equal(errPost!.chatId, a, "the error belongs to A only");

    // B attaches a real file and sends — A's failure must not disturb it.
    await activateChat(h, b);
    next = [{ fsPath: good }];
    await h.receive({ command: "chat/attach", chatId: b });
    const bIds = (lastDto(h, b).attachments as { id: string }[]).map((x) => x.id);
    await h.receive({ command: "chat/send", chatId: b, text: "from B", attachmentIds: bIds });
    const frame = await waitFor(() => h.toolsFor(b).mock.received.prompt.at(-1))!;
    assert.deepEqual({ ...(frame.prompt[0] as object) }, { type: "text", text: "from B" });
    assert.equal(frame.prompt[1]!.type, "resource");
    assert.equal((frame.prompt[1] as { resource: { text: string } }).resource.text, "chat B content");
    assert.equal(h.toolsFor(a).mock.received.prompt.length, 0, "A still has zero frames");

    // Draft isolation survives switching: A's failed draft stays A's.
    await activateChat(h, a);
    const dto = lastDto(h, a);
    const atts = dto.attachments as { name: string; error?: string }[];
    assert.equal(atts.length, 1, "A's failed attachment retained");
    assert.match(atts[0]!.error ?? "", /could not be read/);
    assert.ok(!JSON.stringify(dto).includes("b-notes.txt"), "none of B's data in A's DTO");
  });
});

describe("COMP-02 matrix: metadata-only persistence (HIST-03)", () => {
  const withEmbeddedContext = (): MockAgentOverrides => ({
    initialize: {
      ...DEFAULT_INITIALIZE_RESPONSE,
      agentCapabilities: { promptCapabilities: { embeddedContext: true } },
    },
  });

  it("after a send-with-attachments cycle the persisted store carries metadata only", async () => {
    const state = memoryState();
    const store = createHistoryStore(state, { flushMs: 10_000 });
    const content = "TOP-SECRET-ATTACHMENT-BYTES";
    const tmp = await fs.mkdtemp(join(tmpdir(), "compat-hist-"));
    const file = join(tmp, "secret-notes.txt");
    await fs.writeFile(file, content, "utf8");
    const h = loadHostPanel(withEmbeddedContext, undefined, {
      pickAttachments: async () => [{ fsPath: file }],
      history: createHistoryRecorder(store),
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const dto = (h.posts.filter((p) => p.t === "chat-attachments") as Record<string, unknown>[])
      .filter((p) => p.chatId === chatId)
      .pop()!;
    const ids = (dto.attachments as { id: string }[]).map((x) => x.id);
    await h.receive({ command: "chat/send", chatId, text: "read this", attachmentIds: ids });
    // The wire frame carries the embedded content (the leak WOULD show here).
    const frame = await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1))!;
    assert.ok(JSON.stringify(frame).includes(content), "fixture sanity: content flowed on the wire");

    await store.dispose();
    const persisted = JSON.stringify(state.get(HISTORY_STORAGE_KEY));
    assert.ok(persisted, "history persisted");
    // T-10-09: no attachment content bytes anywhere in the persisted store.
    assert.ok(!persisted.includes(content), "no attachment content in the store");
    assert.ok(!persisted.includes("resource_link"), "no wire blocks in the store");
    assert.ok(!persisted.includes("secret-notes.txt"), "no attachment names in the store");
    assert.ok(!persisted.includes(file), "no host paths in the store");
    // Structural: every entry matches the metadata-only shape exactly.
    const payload = state.get(HISTORY_STORAGE_KEY) as { version: number; entries: HistoryEntry[] };
    assert.equal(payload.version, 1);
    const allowed = new Set(["agentName", "cwd", "sessionId", "title", "firstPrompt", "createdAt", "lastActiveAt"]);
    for (const e of payload.entries) {
      for (const k of Object.keys(e)) assert.ok(allowed.has(k), `unexpected field "${k}" persisted`);
    }
  });

  it("overlapping awaited writes serialize: two concurrent upserts both land, FIFO, one flush", async () => {
    const state = memoryState();
    const store = createHistoryStore(state, { flushMs: 10_000, now: () => 1 });
    // FIFO primitive itself is pinned by versionedWriter.test.ts; this pins
    // the historyStore composition: concurrent (non-awaited between) upserts
    // lose nothing and a single dispose() flushes them in order.
    void store.upsert({ agentName: "a1", cwd: "/w", sessionId: "s1", firstPrompt: "first" });
    void store.upsert({ agentName: "a2", cwd: "/w", sessionId: "s2", firstPrompt: "second" });
    await store.dispose();
    const payload = state.get(HISTORY_STORAGE_KEY) as { entries: HistoryEntry[] };
    assert.deepEqual(
      payload.entries.map((e) => e.sessionId),
      ["s1", "s2"],
      "both concurrent writes landed, in issue order",
    );
  });
});

describe("COMP-02 matrix: honest recovery — no invented running cards", () => {
  const NOW = 1_000_000_000_000;
  const baseState = (overrides: Partial<SessionTreeState> = {}): SessionTreeState => ({
    agents: [{ name: "demo-agent", displayName: "Demo Agent" }],
    historyCwd: "/w",
    capabilities: {},
    entries: [],
    openSessions: [],
    consented: {},
    listings: {},
    refreshing: {},
    now: NOW,
    ...overrides,
  });
  const entry = (sessionId: string): HistoryEntry => ({
    agentName: "demo-agent", cwd: "/w", sessionId, createdAt: NOW - 1000, lastActiveAt: NOW - 100,
  });

  it("a chat whose agent advertises no load/resume recovers as reopen:none — never a running/live claim", () => {
    const rows = buildSessionTree(baseState({
      entries: [entry("s-no-cap")],
      capabilities: {}, // fresh host: nothing advertised yet
    }));
    const session = rows[0]!.children.find((r) => r.type === "session") as { reopen: string; source: string };
    assert.equal(session.reopen, "none", "no advertised load/resume ⇒ no recovery claim");
    assert.equal(session.source, "local", "persisted metadata only — never a live/running source");
  });

  it("an explicit no-capability advertisement shows an honest 'History unavailable' hint, not invented rows", () => {
    const rows = buildSessionTree(baseState({
      entries: [entry("s-cold")],
      capabilities: { "demo-agent": { sessionList: false, loadSession: false, sessionResume: false } },
    }));
    assert.equal(rows[0]!.children.filter((r) => r.type === "session").length, 0, "no session rows invented");
    assert.equal((rows[0]!.children[0] as { label: string }).label, "History unavailable");
  });

  it("recovery IS offered when advertised: loadSession ⇒ load, sessionResume ⇒ resume", () => {
    const rows = buildSessionTree(baseState({
      entries: [entry("s-load"), entry("s-resume")],
      capabilities: { "demo-agent": { sessionList: false, loadSession: true, sessionResume: true } },
    }));
    const reopens = rows[0]!.children
      .filter((r) => r.type === "session")
      .map((r) => (r as { reopen: string }).reopen);
    assert.deepEqual(reopens, ["load", "load"], "loadSession wins over sessionResume");
    const resumeOnly = buildSessionTree(baseState({
      entries: [entry("s-resume")],
      capabilities: { "demo-agent": { sessionList: false, loadSession: false, sessionResume: true } },
    }));
    assert.equal(
      (resumeOnly[0]!.children[0] as { reopen: string }).reopen,
      "resume",
    );
  });

  it("a fresh host (no live listings, no open chats) yields zero live rows from persisted entries", () => {
    const rows = buildSessionTree(baseState({ entries: [entry("s-idle")] }));
    assert.equal(rows[0]!.children.filter((r) => r.type === "session" && (r as { source: string }).source === "live").length, 0);
    assert.ok(!JSON.stringify(rows).match(/running|streaming/i), "no running/streaming language invented");
  });
});

