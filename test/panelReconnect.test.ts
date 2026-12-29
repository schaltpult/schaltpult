// VS Code chat/reconnect restores the same chat through the shared application
// service: cwd, session and queue stay; a consent-required refusal runs the
// consent flow for the current definition and resumes the same action.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ConsentStore } from "../src/discovery/consent.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { activateChat, flushTwice, loadHostPanel, startChat, type HostHarness, waitUntil, waitForValue } from "./support/panelHostHarness.js";

const LOAD_CAPS = { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } };

type ViewPost = {
  t: "view";
  view: string;
  chatId?: string;
  agentName?: string;
  args?: string[];
};

const lastConsentView = (h: HostHarness): ViewPost | undefined =>
  [...h.posts].reverse().find((p) => p.t === "view" && (p as ViewPost).view === "consent") as ViewPost | undefined;

const noticePosts = (h: HostHarness): Record<string, unknown>[] =>
  h.posts.filter((p) => p.t === "notice");

async function dispose(h: HostHarness): Promise<void> {
  await Promise.all(h.registry.all().map((entry) => entry.chat.dispose()));
  h.dispose();
}

async function crashChat(h: HostHarness, chatId: string): Promise<void> {
  h.toolsFor(chatId).crash({ code: 1, signal: null, stderr: "crashed" });
  await waitForValue(() => {
    const phase = h.registry.get(chatId)?.chat.state().lifecycle.phase;
    return phase === "crashed" || phase === "error" ? phase : undefined;
  });
  await flushTwice();
}

function entryOf(args: readonly string[]): CatalogEntry {
  return { name: "demo-agent", agentDefinition: { command: "mock", args: [...args] } } as CatalogEntry;
}

describe("VS Code chat/reconnect restores the same chat", () => {
  it("keeps the non-default cwd and session without starting a new chat or opening the folder picker", async () => {
    const pickerCalls: string[] = [];
    const h = loadHostPanel(
      () => ({ initialize: LOAD_CAPS, loadSession: async () => ({}) }),
      undefined,
      {
        pickFolder: async (dir) => {
          pickerCalls.push(String(dir));
          return "/picked";
        },
      },
    );
    try {
      await h.receive({ command: "welcome/click", name: "demo-agent", cwdDir: "/proj/b" });
      const shown = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as
        | { chatId?: string }
        | undefined;
      assert.equal(typeof shown?.chatId, "string");
      const chatId = shown!.chatId!;
      await h.receive({ command: "chat/send", chatId, text: "hello" });
      await waitForValue(() => h.toolsFor(chatId).mock.received.prompt.at(-1));

      assert.equal(h.registry.get(chatId)!.cwd, "/proj/b");
      assert.equal(h.registry.get(chatId)!.chat.state().sessionId, "s1");
      const mock = h.toolsFor(chatId).mock;
      const inits = mock.received.initialize.length;
      const newSessions = mock.received.sessionNew.length;

      await crashChat(h, chatId);
      await h.receive({ command: "chat/reconnect", chatId });
      const entry = await waitForValue(() => {
        const all = h.registry.all();
        return all.length === 1 && all[0]!.chat.state().lifecycle.phase === "ready"
          ? all[0]!
          : undefined;
      });
      await flushTwice();

      assert.equal(entry.chatId, chatId, "the same chat was kept, not replaced");
      assert.equal(entry.cwd, "/proj/b", "cwd preserved");
      assert.equal(entry.chat.state().sessionId, "s1", "session preserved");
      assert.equal(mock.received.initialize.length, inits + 1, "the shared reconnect spawned once");
      assert.equal(mock.received.sessionNew.length, newSessions, "no new session was created");
      assert.deepEqual(mock.received.load.map((p) => p.sessionId), ["s1"], "existing session restored");
      assert.deepEqual(pickerCalls, [], "no folder picker");
      assert.deepEqual(noticePosts(h), [], "no refusal notice");
    } finally {
      await dispose(h);
    }
  });

  it("a consent-required session reopen keeps the cwd and session through the consent fallback", async () => {
    let granted = false;
    const grants: string[][] = [];
    const consent: ConsentStore = {
      has: () => granted,
      grant: (_name, agentDefinition) => {
        granted = true;
        grants.push([...(agentDefinition.args ?? [])]);
      },
      revoke: () => {},
      flush: async () => undefined,
    };
    const catalog = [entryOf([])];
    const h = loadHostPanel(
      () => ({ initialize: LOAD_CAPS, loadSession: async () => ({}) }),
      undefined,
      {
        catalog,
        consent,
        pickFolder: async () => {
          throw new Error("no folder picker expected");
        },
      },
    );
    try {
      await h.panel.openExistingSession({
        agentName: "demo-agent",
        cwd: "/proj/b",
        sessionId: "sess-9",
        via: "load",
      });
      const consentCard = await waitForValue(() => lastConsentView(h));
      assert.equal(consentCard.chatId !== undefined, true, "consent card names a pending chat");

      await h.receive({ command: "consent/accept", chatId: consentCard.chatId });
      const entry = await waitForValue(() => {
        const first = h.registry.all()[0];
        return first !== undefined && first.chat.state().lifecycle.phase === "ready" ? first : undefined;
      });
      await flushTwice();

      assert.equal(h.registry.all().length, 1, "one chat opened");
      assert.equal(grants.length, 1, "consent granted once");
      assert.equal(entry.cwd, "/proj/b", "cwd preserved");
      assert.equal(entry.chat.state().sessionId, "sess-9", "session preserved");
      const mock = h.toolsFor(entry.chatId).mock;
      assert.equal(mock.received.sessionNew.length, 0, "no new session was created");
      assert.deepEqual(mock.received.load.map((p) => p.sessionId), ["sess-9"]);
      assert.equal(mock.received.load[0]!.cwd, "/proj/b");
    } finally {
      await dispose(h);
    }
  });

  it("a changed agent definition shows consent and, once granted, reconnects the same chat and session", async () => {
    let grantedArgs: readonly string[] | undefined = [];
    const grants: string[][] = [];
    const consent: ConsentStore = {
      has: (_name, agentDefinition) =>
        grantedArgs !== undefined &&
        JSON.stringify(agentDefinition.args ?? []) === JSON.stringify(grantedArgs),
      grant: (_name, agentDefinition) => {
        grantedArgs = [...(agentDefinition.args ?? [])];
        grants.push([...grantedArgs]);
      },
      revoke: () => {},
      flush: async () => undefined,
    };
    const catalog: CatalogEntry[] = [entryOf([])];
    const h = loadHostPanel(
      () => ({ initialize: LOAD_CAPS, loadSession: async () => ({}) }),
      undefined,
      { catalog, consent },
    );
    try {
      await h.receive({ command: "welcome/click", name: "demo-agent", cwdDir: "/proj/b" });
      const shown = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as
        | { chatId?: string }
        | undefined;
      const chatId = shown!.chatId!;
      await h.receive({ command: "chat/send", chatId, text: "hello" });
      await waitForValue(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
      const mock = h.toolsFor(chatId).mock;
      await crashChat(h, chatId);

      catalog[0] = entryOf(["--changed"]);
      await h.receive({ command: "chat/reconnect", chatId });
      const consentCard = await waitForValue(() => lastConsentView(h));
      assert.equal(consentCard.agentName, "demo-agent");
      assert.deepEqual(consentCard.args, ["--changed"], "consent shows the current definition");
      assert.deepEqual(noticePosts(h), [], "the consent refusal is not shown as an error notice");

      await h.receive({ command: "consent/accept", chatId: consentCard.chatId });
      const entry = await waitForValue(() => {
        const all = h.registry.all();
        return all.length === 1 && all[0]!.chat.state().lifecycle.phase === "ready"
          ? all[0]!
          : undefined;
      });
      await flushTwice();

      assert.deepEqual(grants, [["--changed"]], "consent granted for the current definition");
      assert.equal(entry.chatId, chatId, "the same chat reconnected");
      assert.equal(entry.cwd, "/proj/b", "cwd preserved");
      assert.equal(entry.chat.state().sessionId, "s1", "session preserved");
      assert.equal(mock.received.sessionNew.length, 1, "no new session was created");
      assert.deepEqual(mock.received.load.map((p) => p.sessionId), ["s1"]);
      assert.deepEqual(noticePosts(h), [], "no error notice after consent");
    } finally {
      await dispose(h);
    }
  });

  it("keeps the chat in the registry when the reconnect's initialize fails, then restores the same session", async () => {
    let initializes = 0;
    const h = loadHostPanel(() => ({
      initializeFn: () => {
        initializes += 1;
        if (initializes === 2) throw new RequestError(-32603, "initialize boom");
        return LOAD_CAPS;
      },
    }));
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "hello" });
      await waitForValue(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
      await h.receive({ command: "chat/draft", chatId, text: "kept draft" });
      const mock = h.toolsFor(chatId).mock;
      const newSessions = mock.received.sessionNew.length;
      await crashChat(h, chatId);

      await h.receive({ command: "chat/reconnect", chatId });
      const notice = await waitForValue(() => noticePosts(h).find((post) => post.code === "recovery.reconnect-failed"));
      await flushTwice();
      assert.equal(notice.chatId, chatId);
      assert.equal(notice.tone, "error");
      assert.equal(h.registry.all().length, 1, "the chat stays in the registry");
      const kept = h.registry.get(chatId)!;
      assert.equal(kept.chat.state().lifecycle.phase, "crashed", "the chat rests in the Reconnect state");
      assert.equal(kept.chat.state().binding.state, "established");
      const users = kept.chat.snapshot().items
        .filter((item) => item.type === "user")
        .map((item) => (item as { text: string }).text);
      assert.deepEqual(users, ["hello"], "the transcript is kept");
      assert.ok(
        kept.chat.snapshot().items.some((item) => item.type === "crash" && item.text === "initialize boom"),
        "the failed reconnect lands on the crash/Reconnect row",
      );
      await activateChat(h, chatId);
      const view = [...h.posts].reverse().find(
        (post) => post.t === "view" && post.view === "show-chat" && post.chatId === chatId,
      ) as { draft?: string | null } | undefined;
      assert.equal(view?.draft, "kept draft", "the draft is kept");

      await h.receive({ command: "chat/reconnect", chatId });
      const entry = await waitForValue(() => {
        const all = h.registry.all();
        return all.length === 1 && all[0]!.chat.state().lifecycle.phase === "ready"
          ? all[0]!
          : undefined;
      });
      await flushTwice();
      assert.equal(entry.chatId, chatId, "the same chat was kept");
      assert.equal(entry.chat.state().sessionId, "s1", "the original session was restored");
      assert.deepEqual(mock.received.load.map((params) => params.sessionId), ["s1"]);
      assert.equal(mock.received.sessionNew.length, newSessions, "no new session was created");
      assert.equal(
        noticePosts(h).filter((post) => post.code === "recovery.reconnect-failed").length,
        1,
        "the failed reconnect notice was shown once",
      );
    } finally {
      await dispose(h);
    }
  });

  it("posts one recovery.reconnect-failed notice when the reconnect is refused", async () => {
    const catalog: CatalogEntry[] = [entryOf([])];
    const h = loadHostPanel(undefined, undefined, { catalog });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "hello" });
      await waitForValue(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
      await crashChat(h, chatId);
      catalog.length = 0;

      await h.receive({ command: "chat/reconnect", chatId });
      const notice = await waitForValue(() => noticePosts(h)[0]);
      assert.equal(notice.t, "notice");
      assert.equal(notice.code, "recovery.reconnect-failed");
      assert.equal(notice.chatId, chatId);
      assert.equal(notice.tone, "error");
      assert.match(
        String(notice.text),
        /^Reconnect refused: agent definition "demo-agent" is not in the current effective catalog/,
      );
      assert.equal(h.registry.all().length, 1, "the same chat stays open");
    } finally {
      await dispose(h);
    }
  });
  it("a crash during a replaying restore re-presents the rolled-back transcript before the crash row", async () => {
    let rejectLoad!: (error: Error) => void;
    let loadStarted = false;
    const h = loadHostPanel((getMock) => ({
      initialize: LOAD_CAPS,
      loadSession: () => {
        loadStarted = true;
        const mock = getMock();
        mock.emitSessionUpdate("s1", { sessionUpdate: "session_info_update", title: "Replay title" } as never);
        mock.emitSessionUpdate("s1", {
          sessionUpdate: "agent_message_chunk",
          messageId: "p1",
          content: { type: "text", text: "replayed" },
        } as never);
        return new Promise((_resolve, reject) => { rejectLoad = reject; });
      },
    }));
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "hello" });
      await waitForValue(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
      await flushTwice();
      const before = h.posts.length;
      const reconnecting = h.registry.get(chatId)!.chat.reconnect();
      await waitUntil(() => loadStarted);
      await flushTwice();
      h.toolsFor(chatId).crash({ code: 1, signal: null, stderr: "boom" });
      await flushTwice();
      rejectLoad(new Error("closed"));
      await reconnecting.catch(() => undefined);
      await flushTwice();

      const posts = h.posts.slice(before);
      const snapshotIndex = posts.findIndex((post) => post.t === "snapshot");
      const crashIndex = posts.findIndex((post) => post.t === "op" && JSON.stringify(post).includes('"type":"crash"'));
      assert.ok(snapshotIndex >= 0, "one fresh base is installed");
      assert.ok(crashIndex > snapshotIndex, "the crash row follows the restored base");
      const snapshot = posts[snapshotIndex] as { items: Array<{ text?: string }> };
      assert.ok(snapshot.items.some((item) => item.text === "turn 1"), "the pre-replay transcript is back");
      assert.equal(snapshot.items.some((item) => item.text === "replayed"), false, "the staged replay is gone");
      const chat = h.registry.get(chatId)!.chat;
      assert.equal(chat.sessionTitle(), undefined, "the replayed title was rolled back");
      assert.equal(chat.state().binding.state, "failed-open");
    } finally {
      await dispose(h);
    }
  });

});