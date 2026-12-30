// A terminal command chosen while the connection is not live changes nothing
// and says so; background edits stay silent; pending picks do not outlive a
// connection loss.

import { createAgentsMemory } from "../src/client/agentProjects.js";
import assert from "node:assert/strict";
import type { ComposerPort, TuiClientOptions } from "../src/tui/client.js";
import { createTuiClient } from "../src/tui/client.js";
import { createMemoryStore, type ServerLink } from "../src/tui/nodePorts.js";
import type { ClientSocket, ClientTimers, SocketEvents } from "../src/client/ports.js";
import type { HostMessage } from "../src/wire/protocol.js";
import { reopenChatWhenUsable } from "../src/tui/app.js";
import { createPrompts } from "../src/tui/prompts.js";
import { createTheme } from "../src/tui/theme.js";
import { DISCARD_PROMPT } from "../src/presentation/failedWorkCopy.js";
import { COMMAND_COPY } from "../src/presentation/commandCopy.js";

const DISCARD_LABEL = COMMAND_COPY["failedWork.discard"].label;
import type { PromptModel, PromptRow } from "../src/tui/views/promptPanel.js";

type FakeSocket = ClientSocket & { readonly sent: string[]; readonly events: SocketEvents; finish(code?: number): void };

function setup(initialText = "", shown = true) {
  const sockets: FakeSocket[] = [];
  const scheduled: Array<{ handle: number; run: () => void; cancelled: boolean }> = [];
  let nextHandle = 0;
  const timers: ClientTimers = {
    now: () => 0,
    schedule: (_delay, run) => {
      const entry = { handle: ++nextHandle, run, cancelled: false };
      scheduled.push(entry);
      return entry.handle;
    },
    cancel: handle => {
      const entry = scheduled.find(candidate => candidate.handle === handle);
      if (entry !== undefined) entry.cancelled = true;
    },
  };
  const link: ServerLink = {
    origin: "http://127.0.0.1:1",
    http: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    openSocket: events => {
      let readyState = 1;
      const sent: string[] = [];
      const socket: FakeSocket = {
        get readyState() { return readyState; },
        sent,
        events,
        send: data => { sent.push(data); },
        close: () => { readyState = 3; },
        finish: code => {
          readyState = 3;
          events.close(code ?? 1006);
        },
      };
      sockets.push(socket);
      return socket;
    },
    runtimeTag: async () => undefined,
  };
  const told: string[] = [];
  const kept: Array<{ title: string; text: string }> = [];
  const composerFrames: HostMessage[] = [];
  let composerText = initialText;
  const composer = {
    text: () => composerText,
    textOf: () => "",
    focus: () => {},
    onFrame: (frame: HostMessage) => { composerFrames.push(frame); },
    remember: () => {},
    chatClosed: () => {},
  } satisfies ComposerPort;
  const options: TuiClientOptions = {
    link,
    storage: createMemoryStore(),
    project: { projectId: "p", canonicalDir: "/p" },
    timers,
    openedElsewhere: () => {},
    agentsMemory: createAgentsMemory(),
    changed: () => {},
    signedOut: () => {},
    chatVisible: () => true,
    away: () => false,
    composer,
    keep: (title, text) => { kept.push({ title, text }); },
    serverReset: () => {},
    launchFailed: () => {},
    tell: text => { told.push(text); },
  };
  const client = createTuiClient(options);
  client.start();
  const first = sockets[0]!;
  const live = (socket: FakeSocket): void => {
    socket.events.message(JSON.stringify({ type: "session/status", status: "authorized" }));
    socket.events.message(JSON.stringify({ t: "view", view: "show-chat", chatId: "c", cwd: "/" }));
  };
  if (shown) live(first);
  const reconnect = async (): Promise<FakeSocket> => {
    for (let i = 0; i < 20 && sockets.length < 2; i++) {
      for (const entry of scheduled.splice(0)) if (!entry.cancelled) entry.run();
      await new Promise(resolve => setImmediate(resolve));
    }
    return sockets[1]!;
  };
  return { client, sockets, first, live, reconnect, told, kept, composerFrames, scheduled };
}

describe("terminal client: offline commands and pending picks", () => {
  it("says nothing changed for a chosen offline command, keeps background edits silent, and keeps the send refusal", () => {
    const h = setup();
    assert.equal(h.client.connection(), "live");
    h.first.finish();
    assert.notEqual(h.client.connection(), "live");
    const before = h.first.sent.length;
    assert.equal(h.client.command("overview/rename", { title: "renamed" }), false);
    assert.deepEqual(h.told, ["Not connected to the server. Nothing was changed."]);
    assert.equal(h.first.sent.length, before);

    h.told.length = 0;
    assert.equal(h.client.command("chat/draft", { text: "half" }), false);
    assert.equal(h.client.command("chat/partial-form", { interactionId: "i", values: {} }), false);
    assert.equal(h.client.command("child/viewport", { childId: "k", pinned: true }), false);
    assert.equal(h.client.projectCommand({ command: "roots/ack", chatId: "c", revision: 1 }), false);
    assert.deepEqual(h.told, []);
    assert.equal(h.first.sent.length, before);

    h.client.command("chat/send", { text: "hello" });
    assert.deepEqual(h.told, []);
    assert.ok(h.composerFrames.some(frame => frame.t === "submission-state" && frame.chatId === "c" && frame.state === "refused"));
    assert.equal(h.first.sent.length, before);
  });

  it("tells for an offline project command too", () => {
    const h = setup();
    h.first.finish();
    assert.equal(h.client.projectCommand({ command: "overview/pin", chatId: "c", pinned: true }), false);
    assert.deepEqual(h.told, ["Not connected to the server. Nothing was changed."]);
  });

  it("sends once the connection is live again and does not tell", async () => {
    const h = setup();
    h.first.finish();
    // The session probe settles after the close before it arms the retry.
    await new Promise(resolve => setImmediate(resolve));
    for (const entry of [...h.scheduled]) if (!entry.cancelled) entry.run();
    const second = h.sockets[1];
    assert.ok(second);
    h.live(second!);
    h.told.length = 0;
    assert.equal(h.client.command("overview/rename", { title: "renamed" }), true);
    assert.deepEqual(h.told, []);
    const frame = JSON.parse(second!.sent.at(-1)!) as Record<string, unknown>;
    assert.equal(frame.command, "overview/rename");
    assert.equal(frame.title, "renamed");
  });

  it("clears a pending pick when the connection stops being live", () => {
    const h = setup();
    h.client.feed.model.session.pendingPicks = { model: "m2" };
    h.first.finish();
    assert.deepEqual(h.client.feed.model.session.pendingPicks, {});
  });

  it("tells for openChat and openChild chosen offline and records no navigation request", async () => {
    const h = setup();
    h.first.finish();
    h.told.length = 0;
    const before = h.first.sent.length;
    assert.equal(h.client.openChat("other"), false);
    assert.equal(h.client.openChild("other", "kid"), false);
    assert.deepEqual(h.told, ["Not connected to the server. Nothing was changed.", "Not connected to the server. Nothing was changed."]);
    assert.equal(h.first.sent.length, before);

    const second = await h.reconnect();
    h.live(second);
    assert.equal(h.client.connection(), "live");
  });

  it("releases a navigation request made just before the connection loss", async () => {
    const h = setup();
    assert.equal(h.client.openChat("other"), true);
    h.first.finish();
    const second = await h.reconnect();
    h.live(second);
    assert.equal(h.client.connection(), "live");
  });

  it("opens the first chat of a project that shows none yet", () => {
    const h = setup("", false);
    h.first.events.message(JSON.stringify({ type: "session/status", status: "authorized" }));
    assert.equal(h.client.connection(), "connecting");
    assert.equal(h.client.openChat("c"), true);
    assert.deepEqual(h.told, []);
    assert.ok(h.first.sent.some(data => (JSON.parse(data) as { command?: string }).command === "overview/activate"));
  });

  it("reopenChat waits offline without showing a notice or losing the chat", () => {
    const pending: { chatId: string | undefined } = { chatId: "c" };
    let usable = false;
    const opened: string[] = [];
    const feed = { surface: () => "none", model: { session: { currentChatId: "" } } };
    const client = {
      usable: () => usable,
      overview: () => ({}),
      cards: () => [{ chatId: "c" }],
      feed,
      openChat: (chatId: string) => { opened.push(chatId); return true; },
    };
    reopenChatWhenUsable(pending, client, chatId => { opened.push(chatId); });
    assert.equal(opened.length, 0, "nothing opens while offline");
    assert.equal(pending.chatId, "c", "the chat to reopen is kept");

    usable = true;
    reopenChatWhenUsable(pending, client, chatId => { opened.push(chatId); });
    assert.deepEqual(opened, ["c"]);
    assert.equal(pending.chatId, undefined);
  });

  it("a failed-work action chosen offline sends nothing and the row stays usable", async () => {
    const h = setup();
    const rows = { t: "failed-work", chatId: "c", rows: [{ itemId: "i1", text: "x", outcome: "failed", attachments: [], sequence: 1 }] };
    h.first.events.message(JSON.stringify(rows));
    assert.ok(h.client.failed.first());
    h.first.finish();
    h.told.length = 0;
    h.client.failed.discard("i1");
    assert.deepEqual(h.told, ["Not connected to the server. Nothing was changed."]);
    assert.equal(h.client.failed.first()?.busy, false, "no request is held while offline");

    const second = await h.reconnect();
    h.live(second);
    second.events.message(JSON.stringify({ ...rows, live: true }));
    h.told.length = 0;
    h.client.failed.discard("i1");
    assert.deepEqual(h.told, []);
    assert.ok(second.sent.some(data => (JSON.parse(data) as { command?: string }).command === "failed/discard"));
  });

  it("keeps the discard confirmation usable after an offline discard", async () => {
    const h = setup();
    const rows = { t: "failed-work", chatId: "c", rows: [{ itemId: "i1", text: "x", outcome: "failed", attachments: [], sequence: 1 }] };
    h.first.events.message(JSON.stringify(rows));
    const prompts = createPrompts(h.client, createTheme({}));
    type Choice = Extract<PromptRow, { kind: "choice" }>;
    const choice = (model: PromptModel, label: string): Choice => {
      const row = model.rows.find((candidate): candidate is Choice => candidate.kind === "choice" && candidate.label === label);
      assert.ok(row, `choice ${label}`);
      return row;
    };
    choice(prompts.current()!, `${DISCARD_LABEL}…`).run();
    assert.equal(prompts.current()!.title, DISCARD_PROMPT);
    h.first.finish();
    h.told.length = 0;
    choice(prompts.current()!, DISCARD_LABEL).run();
    assert.deepEqual(h.told, ["Not connected to the server. Nothing was changed."]);
    assert.equal(h.client.failed.first()?.busy, false);
    const still = prompts.current()!;
    assert.equal(still.title, DISCARD_PROMPT, "the confirmation stays usable");
    assert.ok(choice(still, "Keep"));
    assert.ok(choice(still, DISCARD_LABEL));

    const second = await h.reconnect();
    h.live(second);
    assert.equal(h.client.connection(), "live");
  });

  it("keeps the composer text when its chat ended while the tab was away", () => {
    const h = setup("DRAFT");
    h.first.events.message(JSON.stringify({ t: "tab/ended", chatId: "c", title: "Chat 1" }));
    assert.deepEqual(h.kept, [{ title: "Chat 1", text: "DRAFT" }]);
  });

  it("an early stopped surface installs the connection so a later receipts push applies", () => {
    const h = setup("", false);
    h.first.events.message(JSON.stringify({ type: "session/status", status: "authorized" }));
    h.first.events.message(JSON.stringify({ t: "stop/stopped", chatId: "c" }));
    assert.equal(h.client.connection(), "live", "the stopped surface is a base install");
    h.first.events.message(JSON.stringify({
      t: "receipts",
      receipts: [],
      rejected: [{ chatId: "c", actionId: "a1", sequence: 1, count: 1 }],
    }));
    assert.deepEqual(h.client.unsent().map(row => row.actionId), ["a1"]);
  });

  it("a welcome without a chat installs the connection so a later receipts push applies", () => {
    const h = setup("", false);
    h.first.events.message(JSON.stringify({ type: "session/status", status: "authorized" }));
    h.first.events.message(JSON.stringify({ t: "view", view: "welcome" }));
    assert.equal(h.client.connection(), "live", "the launcher surface is a base install");
    h.first.events.message(JSON.stringify({
      t: "receipts",
      receipts: [],
      rejected: [{ chatId: "c", actionId: "a2", sequence: 1, count: 1 }],
    }));
    assert.deepEqual(h.client.unsent().map(row => row.actionId), ["a2"]);
  });

  it("a no-chat overview installs the connection through the shared step", () => {
    const h = setup("", false);
    h.first.events.message(JSON.stringify({ type: "session/status", status: "authorized" }));
    h.first.events.message(JSON.stringify({ t: "overview", snapshot: { cards: [] } }));
    assert.equal(h.client.connection(), "live");
    h.first.events.message(JSON.stringify({
      t: "receipts",
      receipts: [],
      rejected: [{ chatId: "c", actionId: "a3", sequence: 1, count: 1 }],
    }));
    assert.deepEqual(h.client.unsent().map(row => row.actionId), ["a3"]);
  });
});
