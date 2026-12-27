// Small rules of the terminal client that need no server.

import type { ServerFrame } from "../src/wire/standaloneFrames.js";
import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import type { TuiClient } from "../src/tui/client.js";
import { historyPage } from "../src/tui/agentRows.js";
import { createCompletion } from "../src/tui/completion.js";
import { readDesktopImage } from "../src/tui/desktopClipboard.js";
import { createFailedWork } from "../src/tui/failedWork.js";
import { chatMenu, settingPage, type MenuHost } from "../src/tui/chatMenu.js";
import { createChatFeed } from "../src/client/chatFeed.js";
import { createChatMemory } from "../src/presentation/chatMemory.js";
import { START_LOCK_FILE, takeStartLock } from "../src/tui/startLock.js";
import { createTheme } from "../src/tui/theme.js";
import { PromptPanel } from "../src/tui/views/promptPanel.js";
import { createFileView } from "../src/tui/views/fileView.js";
import { validateFormAnswer } from "../src/presentation/elicitationForm.js";
import { quitQuestion } from "../src/tui/runningWork.js";

describe("terminal client guards", () => {
  it("a click cannot answer a question that has just appeared, also without the focus", () => {
    let now = 1000;
    let answered = 0;
    let key = "first";
    const panel = new PromptPanel({
      theme: createTheme({}), now: () => now, maxHeight: () => 10,
      model: () => ({ key, title: "Permission", rows: [{ kind: "choice", label: "Allow", run: () => { answered++; } }] }),
    });
    const click = (): void => { panel.handleMouse({ type: "click", button: "left", x: 0, y: 1 } as TuiMouseEvent); };
    panel.render(80);
    click();
    assert.equal(answered, 0);
    now += 400;
    click();
    assert.equal(answered, 1);
    key = "second";
    panel.render(80);
    click();
    assert.equal(answered, 1);
  });

  it("only one client has the start lock, and one left behind does not block", () => {
    const directory = mkdtempSync(join(tmpdir(), "schaltpult-lock-"));
    const path = join(directory, START_LOCK_FILE);
    try {
      const unlock = takeStartLock(directory);
      assert.ok(unlock);
      assert.equal(takeStartLock(directory), undefined);
      unlock();
      assert.equal(existsSync(path), false);
      for (const [content, old] of [["2147483647 dead", false], [`${process.pid} old`, true]] as const) {
        writeFileSync(path, content);
        if (old) utimesSync(path, new Date(0), new Date(0));
        assert.equal(takeStartLock(directory), undefined);
        const next = takeStartLock(directory);
        assert.ok(next, content);
        next();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("completion lists only directories that a listing has shown", async () => {
    const asked: string[] = [];
    const files: Record<string, { name: string; path: string; kind: "dir" | "file" }[]> = {
      "": [{ name: "src", path: "src", kind: "dir" }], src: [{ name: "tui", path: "src/tui", kind: "dir" }], "src/tui": [{ name: "app.ts", path: "src/tui/app.ts", kind: "file" }],
    };
    const completion = createCompletion({ commands: () => [], listFiles: async directory => { asked.push(directory); return (files[directory] ?? []) as never; } });
    const complete = (text: string) => completion.getSuggestions([text], 0, text.length, { signal: new AbortController().signal } as never);
    assert.equal(await complete("add @types/node"), null);
    assert.deepEqual(asked, [""]);
    assert.equal((await complete("read @src/tui/ap"))?.items.length, 1);
    assert.deepEqual(asked, ["", "src", "src/tui"]);
  });

  it("offers no command or file whose name would act on the terminal", async () => {
    const evil = "plan\x1b]52;c;eA==\x07";
    const completion = createCompletion({
      commands: () => [{ name: evil, description: "" }, { name: "plain", description: "" }],
      listFiles: async () => [{ name: evil, kind: "file" }, { name: "plain.txt", kind: "file" }] as never,
    });
    const complete = async (text: string) => (await completion.getSuggestions([text], 0, text.length, { signal: new AbortController().signal } as never))?.items.map(item => item.value);
    assert.deepEqual(await complete("/pl"), ["/plain"]);
    const files = await complete("@pl");
    assert.equal(files?.length, 1);
    assert.match(files![0]!, /plain\.txt/);
  });

  it("scrolls a file of one very long line to its end", () => {
    const view = createFileView({ theme: createTheme({ NO_COLOR: "1" }), text: `start${"x".repeat(9000)}finish`, height: () => 10, scrollbars: () => false, onKey() {} });
    const shown = (): string => stripVTControlCharacters(view.render(80).join("\n"));
    assert.match(shown(), /^1 start/);
    view.handleInput("\x1b[F");
    assert.match(shown(), /finish/);
    view.handleInput("\x1b[H");
    view.handleInput("\x1b[B");
    assert.doesNotMatch(shown(), /start/, "one step is one row");
  });

  it("an optional choice taken back is blank, a required one is missing", () => {
    const field = { name: "tags", label: "Tags", control: "multi" as const, required: false, minItems: 1, options: [{ value: "a", label: "a" }] };
    assert.deepEqual(validateFormAnswer([field], [], { tags: [] }), { ok: true, values: {} });
    assert.deepEqual(validateFormAnswer([field], ["tags"], { tags: [] }), { ok: false, errors: { tags: "Tags is required." } });
  });

  it("the saved sessions stop loading when the list has arrived empty", () => {
    let history: { rows: [] } | undefined;
    const page = historyPage({ history: () => history } as unknown as TuiClient, createTheme({}), { close() {}, copy() {}, newChat() {}, startChat() {} });
    const empty = page.empty as () => string;
    assert.equal(empty(), "Loading…");
    history = { rows: [] };
    assert.equal(empty(), "This project has no agents.");
  });

  it("tells a too large clipboard image, a silent program and no image apart", async () => {
    const node = (code: string, timeoutMs?: number) => readDesktopImage({ command: process.execPath, args: ["-e", code] }, 1000, timeoutMs);
    assert.equal((await node("process.stdout.write('x'.repeat(1000))"))?.length, 1000);
    assert.ok((await node("process.stdout.write('x'.repeat(200000))"))!.length > 1000);
    assert.equal(await node("process.exit(1)"), undefined);
    await assert.rejects(node("setTimeout(() => {}, 20000)", 200), /gave no answer/);
    await assert.rejects(readDesktopImage({ command: "schaltpult-no-such-program", args: [] }, 1000), /is not installed/);
  });

  it("an undelivered message is asked for once after a reconnect, and a gone chat is named", () => {
    const posted: Record<string, unknown>[] = [];
    const told: string[] = [];
    const failed = createFailedWork({ chatId: () => "c1", post: message => { posted.push(message); }, recovered() {}, live: () => true, tell: text => { told.push(text); }, changed() {} });
    const receive = (frame: Record<string, unknown>): void => failed.frames.get(frame.t as string)!.handle({ chatId: "c1", ...frame } as unknown as ServerFrame);
    const rows = [{ itemId: "i1", sequence: 1, text: "hello", attachments: [], outcome: "failed" }];
    receive({ t: "failed-work", rows });
    failed.recover("i1");
    failed.recover("i1");
    assert.equal(posted.length, 1);
    const { recoveryId } = posted[0]!;
    failed.socketClosed();
    receive({ t: "failed-work", rows, live: true });
    assert.equal(posted.length, 1, "only the snapshot asks");
    receive({ t: "failed-work", rows });
    receive({ t: "failed-work", rows });
    assert.deepEqual(posted.slice(1), [{ command: "failed/recovery-state", chatId: "c1", recoveryId }]);
    receive({ t: "failed-work-outcome", kind: "pending", recoveryId, itemId: "i1" });
    assert.equal(failed.first()?.busy, true);
    receive({ t: "failed-work-outcome", kind: "refused", reason: "not-presented", recoveryId, itemId: "i1" });
    assert.equal(failed.first()?.busy, false);
    assert.deepEqual(told, ["That conversation is no longer open. The failed message is still listed."]);
  });
});

describe("the chat menu's turn actions", () => {
  it("offers Restart the agent only for a live phase, and Stop this turn also while waiting", () => {
    const feed = createChatFeed();
    feed.apply({ t: "view", view: "show-chat", chatId: "c", cwd: "/", sessionOptions: { source: "none" } } as never);
    const client = {
      feed,
      cards: () => [],
      command: () => true,
      projectCommand: () => true,
      openChat: () => true,
      openChild: () => true,
      messages: () => [],
    } as unknown as TuiClient;
    const memory = createChatMemory();
    const host = {
      memory: () => memory,
      keys: { name: (action: string) => action },
      displayMode: () => "normal",
      waiting: () => 0,
      keptTexts: () => [],
      view: () => ({ agentsHidden: false, menuLayout: "flat" }),
    } as unknown as MenuHost;
    const page = chatMenu(client, createTheme({}), host);
    const labels = (): string[] => page.entries().map(entry => entry.label);

    feed.apply({ t: "turn", chatId: "c", phase: "waiting" } as never);
    assert.ok(labels().includes("Stop this turn"));
    assert.equal(labels().includes("Restart the agent…"), false, "no restart while the agent waits on a question");

    feed.apply({ t: "turn", chatId: "c", phase: "running" } as never);
    assert.ok(labels().includes("Stop this turn"));
    assert.ok(labels().includes("Restart the agent…"));
  });
});

describe("the values of a session option", () => {
  it("the value in effect can be chosen again while another one is on its way", () => {
    const feed = createChatFeed();
    const option = { id: "mode", name: "Mode", category: "mode", currentValue: "a", values: [{ value: "a", label: "A" }, { value: "b", label: "B" }] };
    feed.apply({ t: "view", view: "show-chat", chatId: "c", cwd: "/", sessionOptions: { source: "configOptions", options: [option] } } as never);
    const picks: unknown[] = [];
    const client = { feed, command: (_: string, fields: { value: string }) => { picks.push(fields.value); return true; } } as unknown as TuiClient;
    const pick = (id: string): void => settingPage(client, createTheme({}), "mode")!.entries().find(entry => entry.id === id)!.run!();
    pick("a");
    assert.deepEqual(picks, [], "already in effect");
    pick("b");
    pick("b");
    pick("a");
    assert.deepEqual(picks, ["b", "a"]);
  });
});

describe("the question before quitting", () => {
  const ask = (own: boolean, running: number, scheduled: number, multipleProjects: boolean): string =>
    quitQuestion({ own, running, scheduled, multipleProjects, again: "Ctrl+C" });
  const hint = "The menu can keep the server running.";

  it("names running chats and scheduled messages, and keeps the keep-server hint", () => {
    assert.equal(ask(false, 0, 0, false), "Press Ctrl+C again to quit.");
    assert.equal(ask(true, 0, 0, false), "Press Ctrl+C again to quit.");
    assert.equal(ask(true, 1, 0, false), `1 running chat will stop. Press Ctrl+C again to quit. ${hint}`);
    assert.equal(ask(true, 2, 1, false), `2 running chats will stop, and 1 scheduled message will not be sent on time. Press Ctrl+C again to quit. ${hint}`);
    assert.equal(ask(true, 0, 2, false), `2 scheduled messages will not be sent on time. Press Ctrl+C again to quit. ${hint}`);
    assert.equal(ask(false, 0, 2, false), "Press Ctrl+C again to quit.");
  });

  it("keeps the several-projects sentence and adds the scheduled part", () => {
    assert.equal(ask(true, 0, 0, true), `Chats in all projects will stop. Press Ctrl+C again to quit. ${hint}`);
    assert.equal(ask(true, 0, 2, true), `Chats in all projects will stop, and 2 scheduled messages will not be sent on time. Press Ctrl+C again to quit. ${hint}`);
    assert.equal(ask(true, 1, 2, true), `1 running chat will stop, and 2 scheduled messages will not be sent on time. Press Ctrl+C again to quit. ${hint}`);
  });
});
