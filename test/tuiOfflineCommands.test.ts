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

type FakeSocket = ClientSocket & { readonly sent: string[]; readonly events: SocketEvents; finish(code?: number): void };

function setup(initialText = "") {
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
  } as unknown as ComposerPort;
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
  live(first);
  return { client, sockets, first, live, told, kept, composerFrames, scheduled };
}

describe("terminal client: offline commands and pending picks", () => {
  it("says nothing changed for a chosen offline command, keeps background edits silent, and keeps the send refusal", () => {
    const h = setup();
    assert.equal(h.client.connection(), "live");
    h.first.finish();
    assert.notEqual(h.client.connection(), "live");
    const before = h.first.sent.length;
    assert.equal(h.client.command("overview/rename", { chatId: "c", title: "renamed" }), false);
    assert.deepEqual(h.told, ["Not connected to the server. Nothing was changed."]);
    assert.equal(h.first.sent.length, before);

    h.told.length = 0;
    assert.equal(h.client.command("chat/draft", { text: "half" }), false);
    assert.equal(h.client.command("chat/partial-form", { interactionId: "i", values: {} }), false);
    assert.equal(h.client.command("child/viewport", { chatId: "c", childId: "k" }), false);
    assert.equal(h.client.projectCommand("roots/ack", { chatId: "c", revision: 1 }), false);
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
    assert.equal(h.client.projectCommand("overview/pin", { chatId: "c", pinned: true }), false);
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
    assert.equal(h.client.command("overview/rename", { chatId: "c", title: "renamed" }), true);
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

  it("keeps the composer text when its chat ended while the tab was away", () => {
    const h = setup("DRAFT");
    h.first.events.message(JSON.stringify({ t: "tab/ended", chatId: "c", title: "Conversation 1" }));
    assert.deepEqual(h.kept, [{ title: "Conversation 1", text: "DRAFT" }]);
  });
});
