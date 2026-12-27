// What every client shares: saved messages and their search, the events of a
// chat, the Markdown export, pins, and the message as a file in VS Code.

import assert from "node:assert/strict";
import { createHistoryStore } from "../src/chat/historyStore.js";
import { createPromptHistory, MAX_PROMPT_LENGTH, MAX_PROMPTS } from "../src/chat/promptHistory.js";
import type { CardPrimaryState } from "../src/agentOverview/contract.js";
import { buildAgentGroups } from "../src/agentOverview/agentGroups.js";
import { createChatEventWatcher } from "../src/presentation/chatEvents.js";
import { chatMarkdown, hasMessages, markdownFileName } from "../src/presentation/chatMarkdown.js";
import { noPromptsText, searchPrompts } from "../src/presentation/promptSearch.js";
import { createMessageFiles } from "../src/vscode/messageFiles.js";
import { createNotificationsFeature, NOTIFICATIONS_STORAGE_KEY } from "../src/webapp/features/notificationsFeature.js";
import { memoryState } from "./support/memoryState.js";

const SESSION = { agentName: "echo", cwd: "/p", sessionId: "s1" };

describe("saved messages", () => {
  function store(on = true) {
    const state = memoryState({ clone: true });
    let enabled = on;
    let time = 0;
    const open = () => createPromptHistory(state, { enabled: () => enabled, now: () => ++time });
    return { open, setEnabled: (next: boolean) => { enabled = next; }, state };
  }

  it("keeps the newest first, each text once, across a restart", async () => {
    const { open } = store();
    const prompts = open();
    for (const text of ["one", "two", "one", "  "]) prompts.record({ ...SESSION, text });
    assert.deepEqual(prompts.list().map(prompt => prompt.text), ["one", "two"]);
    await prompts.flush();
    assert.deepEqual(open().list().map(prompt => prompt.text), ["one", "two"]);
  });

  it("limits number and length", () => {
    const prompts = store().open();
    for (let i = 0; i < MAX_PROMPTS + 5; i++) prompts.record({ ...SESSION, text: `text ${i}` });
    prompts.record({ ...SESSION, text: "x".repeat(MAX_PROMPT_LENGTH + 1) });
    assert.equal(prompts.list().length, MAX_PROMPTS);
    assert.equal(prompts.list()[0]!.text, `text ${MAX_PROMPTS + 4}`);
  });

  it("removes what is saved when the setting is off, and saves nothing", async () => {
    const { open, setEnabled, state } = store();
    const prompts = open();
    prompts.record({ ...SESSION, text: "secret" });
    setEnabled(false);
    prompts.settingChanged();
    prompts.record({ ...SESSION, text: "another" });
    await prompts.flush();
    assert.deepEqual(prompts.list(), []);
    assert.doesNotMatch(JSON.stringify(state.writes[state.writes.length - 1]!.value), /secret|another/);
  });

  it("forgets the texts of exactly one session, across a restart", async () => {
    const { open, state } = store();
    const prompts = open();
    prompts.record({ ...SESSION, text: "gone" });
    prompts.record({ ...SESSION, text: "gone too" });
    prompts.record({ ...SESSION, sessionId: "s2", text: "other session" });
    prompts.record({ ...SESSION, cwd: "/q", text: "other folder" });
    prompts.record({ ...SESSION, agentName: "demo", text: "other agent" });
    prompts.forget(SESSION.agentName, SESSION.cwd, SESSION.sessionId);
    await prompts.flush();
    const kept = ["other agent", "other folder", "other session"];
    assert.deepEqual(prompts.list().map(prompt => prompt.text), kept);
    const reopened = open();
    assert.deepEqual(reopened.list().map(prompt => prompt.text), kept);
    const writes = state.writes.length;
    reopened.forget(SESSION.agentName, SESSION.cwd, SESSION.sessionId);
    await reopened.flush();
    assert.equal(state.writes.length, writes, "nothing matched, nothing is written");
  });

  it("finds by words of the text and of the chat's title, in any order", () => {
    const prompts = [{ text: "Fix the login", at: 1, title: "Website" }, { text: "Write tests", at: 2 }];
    assert.deepEqual(searchPrompts(prompts, "LOGIN fix").map(prompt => prompt.text), ["Fix the login"]);
    assert.deepEqual(searchPrompts(prompts, "website").map(prompt => prompt.text), ["Fix the login"]);
    assert.equal(searchPrompts(prompts, " ").length, 2);
    assert.match(noPromptsText({ total: 0, saving: false }), /turned off/);
    assert.match(noPromptsText({ total: 0, saving: true }), /No messages are saved/);
    assert.match(noPromptsText({ total: 3, saving: true }), /matches/);
  });
});

describe("events of a chat", () => {
  const card = (primary: CardPrimaryState, queued = 0) => [{ projectId: "p", projectName: "P", card: { chatId: "c", title: "T", primary, queued } }];
  const asks = () => { const [one] = card("needs-input"); return [{ ...one!, card: { ...one!.card, pendingRequests: ["permission" as const] } }]; };
  function kinds(...states: ReturnType<typeof card>[]): string[] {
    const watcher = createChatEventWatcher();
    return states.flatMap(cards => watcher.observe(cards)).map(event => event.kind);
  }

  it("tells the end of a turn, a failure and a question once", () => {
    assert.deepEqual(kinds(card("working"), card("ready"), card("ready")), ["finished"]);
    assert.deepEqual(kinds(card("working"), card("crashed"), card("crashed")), ["failed"]);
    assert.deepEqual(kinds(card("working"), asks(), asks(), card("working"), card("ready")), ["needs-answer", "finished"]);
  });

  it("says nothing about the first look, the user's own stop, or a turn with more in the queue", () => {
    assert.deepEqual(kinds(asks()), []);
    assert.deepEqual(kinds(card("working"), card("needs-input"), card("working")), [], "a wait that asks nothing");
    assert.deepEqual(kinds(card("working"), card("needs-input"), asks()), ["needs-answer"]);
    assert.deepEqual(kinds(card("working"), card("sign-in-required"), card("sign-in-required")), ["needs-sign-in"]);
    assert.deepEqual(kinds(card("working"), card("cancelling"), card("ready")), []);
    assert.deepEqual(kinds(card("working", 1), card("ready", 1)), []);
  });
});

describe("a chat as Markdown", () => {
  it("writes both sides and one line per tool, without output, logs or reasoning", () => {
    const text = chatMarkdown([
      { type: "user", text: "Hello", attachments: [{ name: "a.png" }] },
      { type: "thought", text: "hidden thought" },
      { type: "tool", title: "Edit `a`", status: "done", diffs: [{ path: "src/a.ts" }], rawOutput: "hidden output" },
      { type: "tool", title: "Run", status: "failed" },
      { type: "agent", text: "Done.\n\n```ts\nx\n```" },
      { type: "stderr", text: "hidden log" },
      { type: "user", text: "Thanks" },
    ], { title: "My\nchat", agent: "Echo" });
    assert.equal(text, [
      "# My chat", "## You", "Hello\n\nAttached: `a.png`", "## Echo",
      "- `` Edit `a` `` changed `src/a.ts`\n- `Run` (failed)", "Done.\n\n```ts\nx\n```", "## You", "Thanks",
    ].join("\n\n") + "\n");
  });

  it("writes a plan's markdown source when present and the checklist otherwise", () => {
    const text = chatMarkdown([
      { type: "user", text: "q" },
      { type: "plan", entries: [], markdown: "# Notes\n\n- one", markdownHtml: "<h1>Notes</h1>" },
      { type: "plan", entries: [{ content: "step", status: "pending", statusLabel: "pending" }] },
    ], { title: "t", agent: "A" });
    assert.equal(text, "# t\n\n## You\n\nq\n\n## A\n\n# Notes\n\n- one\n\n- [ ] step\n");
  });

  it("offers nothing without a message, and a name every file system takes", () => {
    assert.equal(hasMessages([{ type: "notice", text: "x" }]), false);
    assert.equal(hasMessages([{ type: "user", text: "x" }]), true);
    assert.equal(markdownFileName("../Fix: a/b  ü?"), "Fix-a-b-ü.md");
    assert.equal(markdownFileName("///"), "chat.md");
  });

  it("starts a new list under a heading when a row between tools had no text", () => {
    const text = chatMarkdown([
      { type: "tool", title: "a" },
      { type: "user", text: "" },
      { type: "tool", title: "b" },
    ], { title: "t", agent: "A" });
    assert.equal(text, "# t\n\n## A\n\n- `a`\n\n## A\n\n- `b`\n");
  });
});

describe("pinned sessions", () => {
  it("stay when the list is cut, survive activity, and can be unpinned", () => {
    let time = 0;
    const store = createHistoryStore(memoryState(), { now: () => ++time, flushMs: 60_000 });
    store.upsert(SESSION);
    store.pin("echo", "/p", "s1", true);
    for (let i = 0; i < 80; i++) store.upsert({ agentName: "echo", cwd: "/p", sessionId: `other-${i}` });
    store.upsert({ ...SESSION, title: "New title" });
    assert.equal(store.entryFor("echo", "/p", "s1")?.pinned, true);
    store.pin("echo", "/p", "s1", false);
    assert.equal(store.entryFor("echo", "/p", "s1")?.pinned, undefined);
    store.latch();
  });
});

describe("a message in an editor tab", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  it("puts the saved text into the box without the editor's last line break", () => {
    const saved: string[] = [];
    const files = createMessageFiles({ save: (chatId, text) => { saved.push(`${chatId}:${text}`); return "saved"; } });
    const path = files.put("c/1", "Message.md", "draft");
    assert.equal(new TextDecoder().decode(files.read(path)), "draft");
    const before = files.stat(path)!.mtime;
    assert.equal(files.write(path, bytes("a\r\nb\n")), undefined);
    assert.deepEqual(saved, ["c/1:a\nb"]);
    assert.ok(files.stat(path)!.mtime > before);
    files.drop(path);
    assert.equal(files.read(path), undefined);
    assert.match(files.write(path, bytes("x"))!, /no longer open/);
  });

  it("keeps the text in the tab when the box cannot take it", () => {
    let outcome: "closed" | "too-long" = "closed";
    const files = createMessageFiles({ save: () => outcome });
    const path = files.put("c", "Message.md", "draft");
    assert.match(files.write(path, bytes("x"))!, /closed/);
    outcome = "too-long";
    assert.match(files.write(path, bytes("x"))!, /too long/);
    assert.equal(new TextDecoder().decode(files.read(path)), "draft");
  });
});

describe("notifications of the browser", () => {
  const open = (primary: CardPrimaryState) => ({ projectId: "p", name: "P", directory: "/p", cards: [{ chatId: "c", title: "T", primary }] as never });
  const elsewhere = (primary: CardPrimaryState) => ({ projectId: "q", name: "Q", directory: "/q", cards: [{ chatId: "c", title: "Far", agentDisplayName: "Echo", primary }] });
  const model = (own: CardPrimaryState, other?: CardPrimaryState) => buildAgentGroups({
    open: open(own), feed: other === undefined ? undefined : [elsewhere(other)], current: true, collapsed: new Set(), subagents: "waiting",
  });

  function fixture(options: { wanted?: boolean; permission?: string; inFront?: boolean; models?: ReturnType<typeof model>[] } = {}) {
    const shown: { title: string; body: string; tag: string; onclick: (() => void) | null }[] = [];
    const opened: string[] = [];
    const feature = createNotificationsFeature({
      storage: { getItem: (key: string) => key === NOTIFICATIONS_STORAGE_KEY && options.wanted !== false ? "on" : null, setItem() {}, removeItem() {} } as never,
      api: {
        permission: options.permission ?? "granted",
        requestPermission: async () => "granted",
        show: (title, { body, tag }) => {
          const entry = { title, body, tag, onclick: null, close() {} };
          shown.push(entry);
          return entry;
        },
      },
      inFront: () => options.inFront === true,
      openChat: (projectId, chatId) => { opened.push(`${projectId}/${chatId}`); },
    });
    for (const one of options.models ?? [model("working"), model("ready")]) feature.observe(one);
    return { shown, opened };
  }

  it("shows one while the page is not in front, and a click opens the chat", () => {
    const { shown, opened } = fixture();
    assert.deepEqual(shown.map(({ title, body }) => [title, body]), [["T", "The agent finished"]]);
    shown[0]!.onclick!();
    assert.deepEqual(opened, ["p/c"]);
  });

  it("names the project, keeps equal chat ids apart, and is quiet about a project that just appeared", () => {
    const { shown, opened } = fixture({ models: [model("ready"), model("ready", "needs-input"), model("ready", "working"), model("ready", "ready")] });
    assert.deepEqual(shown.map(({ title, body, tag }) => [title, body, tag]), [["Far", "The agent finished (project Q)", "schaltpult:q:c"]]);
    shown[0]!.onclick!();
    assert.deepEqual(opened, ["q/c"]);
  });

  it("shows nothing without the opt-in, without permission, or in front", () => {
    assert.deepEqual(fixture({ wanted: false }).shown, []);
    assert.deepEqual(fixture({ permission: "default" }).shown, []);
    assert.deepEqual(fixture({ inFront: true }).shown, []);
  });
});
