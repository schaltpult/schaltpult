// 47-04 (NAV-02/NAV-03): the per-connection roots presentation — truthful
// cards assembled from runtime facts, per-connection unread/stopping state,
// JSON dedup, and one runtime title store broadcasting to every connection.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { createProjectRuntimes } from "../src/server/projects.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";
import { createRootsPresentation } from "../src/server/rootsPresentation.js";
import { provisionalBinding } from "../src/connection/sessionBinding.js";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { noopLog } from "../src/util/log.js";
import { SMOKE_AGENT } from "./support/smokeAgents.js";


type RuntimeHarness = {
  runtimes: ReturnType<typeof createProjectRuntimes>;
  runtime: ProjectRuntime;
  projectId: string;
  dispose(): Promise<void>;
};

async function runtimeHarness(): Promise<RuntimeHarness> {
  const root = await mkdtemp(join(tmpdir(), "acp-roots-title-"));
  const stateDir = join(root, "state");
  await mkdir(stateDir);
  const projectDir = await realpath(await mkdtemp(join(root, "project-")));
  const runtimes = createProjectRuntimes(createProjectCatalog({ stateDir, log: noopLog }));
  const selected = await runtimes.select(projectDir);
  assert.equal(selected.ok, true);
  if (!selected.ok) throw new Error("project selection failed");
  const runtime = runtimes.get(selected.projectId);
  assert.ok(runtime !== undefined);
  return {
    runtimes,
    runtime,
    projectId: selected.projectId,
    async dispose() {
      for (const candidate of runtimes.all()) {
        await candidate.shutdown();
        candidate.dispose();
      }
      await rm(root, { recursive: true, force: true });
    },
  };
}

describe("ProjectRuntime title store (47, NAV-03/O4)", () => {
  it("stores, reads, and fans a changed chatId to every listener", async () => {
    const harness = await runtimeHarness();
    try {
      const seenA: string[] = [];
      const seenB: string[] = [];
      harness.runtime.onTitleChange((chatId) => seenA.push(chatId));
      const unsubscribeB = harness.runtime.onTitleChange((chatId) => seenB.push(chatId));

      harness.runtime.titles().setTitle("chat-1", "Renamed");
      assert.equal(harness.runtime.titles().titleOf("chat-1"), "Renamed");
      assert.deepEqual(seenA, ["chat-1"]);
      assert.deepEqual(seenB, ["chat-1"]);

      // An unchanged write is inert: no second broadcast, same stored value.
      harness.runtime.titles().setTitle("chat-1", "Renamed");
      assert.deepEqual(seenA, ["chat-1"]);

      unsubscribeB();
      harness.runtime.titles().setTitle("chat-2", "Another");
      assert.deepEqual(seenA, ["chat-1", "chat-2"]);
      assert.deepEqual(seenB, ["chat-1"], "unsubscribe stops delivery");

      harness.runtime.titles().setTitle("chat-1", undefined);
      assert.equal(harness.runtime.titles().titleOf("chat-1"), undefined);
    } finally {
      await harness.dispose();
    }
  });
});

type FakeRoot = {
  chatId: string;
  agentName?: string;
  cwd?: string;
  lifecycle?: unknown;
  turn?: unknown;
  binding?: unknown;
  sessionId?: string;
  sessionTitle?: string;
  ordinal?: number;
  pending?: readonly unknown[];
  queued?: number;
  scheduled?: number;
  health?: unknown;
  creatingSession?: boolean;
  /** Omit the shared aggregate state, as before the first onStateChange. */
  stateUndelivered?: boolean;
};

/** A structural runtime double: only the facts/registry/titles surface the
 * roots presentation is allowed to read. */
function fakeRuntime(roots: readonly FakeRoot[], registryOnly: readonly FakeRoot[] = []) {
  const titles = new Map<string, string>();
  const facts = roots.map((root, index) => ({
    chatId: root.chatId,
    agentName: root.agentName ?? "demo-agent",
    cwd: root.cwd ?? `/work/${index + 1}`,
    ordinal: root.ordinal ?? index + 1,
    ...(root.stateUndelivered === true
      ? {}
      : {
          state: {
            lifecycle: root.lifecycle ?? { phase: "ready" },
            turn: root.turn ?? { phase: "idle" },
            ...(root.binding !== undefined ? { binding: root.binding } : {}),
            creatingSession: root.creatingSession ?? false,
            turnIdentity: { status: "absent" },
          },
        }),
    ...(root.sessionTitle !== undefined ? { sessionTitle: root.sessionTitle } : {}),
    pendingInteractions: root.pending ?? [],
    ...(root.health !== undefined ? { health: root.health } : {}),
  }));
  const entries = new Map([...roots, ...registryOnly].map((root) => [root.chatId, {
    chatId: root.chatId,
    agentName: root.agentName ?? "demo-agent",
    cwd: root.cwd ?? "/work",
    chat: {
      state: () => ({ background: [],
        lifecycle: root.lifecycle ?? { phase: "ready" },
        turn: root.turn ?? { phase: "idle" },
        creatingSession: root.creatingSession ?? false,
        ...(root.sessionId !== undefined ? { sessionId: root.sessionId } : {}),
        binding: root.binding,
      }),
      queuedProjection: () => ({
        count: root.queued ?? 0,
        items: Array.from({ length: root.scheduled ?? 0 }, (_, i) => ({
          id: `scheduled-${i}`, preview: "later", truncated: false, attachments: 0, state: "scheduled", sendAt: 1,
        })),
      }),
      pendingInteractions: () => root.pending ?? [],
      connectionIdentity: () => undefined,
      sessionTitle: () => undefined,
    },
  }]));
  const runtime = {
    application: () => ({ facts: { all: () => facts }, registry: { get: (chatId: string) => entries.get(chatId) } }),
    titles: () => ({
      titleOf: (chatId: string) => titles.get(chatId),
      setTitle: (chatId: string, title: string | undefined) => {
        if (title === undefined) titles.delete(chatId);
        else titles.set(chatId, title);
      },
    }),
  } as unknown as Pick<ProjectRuntime, "application" | "titles">;
  return { runtime, titles, facts };
}

describe("rootsPresentation (47-04, NAV-02)", () => {
  it("assembles creation-order cards with titles, directories and truthful counts", () => {
    const { runtime, titles } = fakeRuntime([
      { chatId: "one", agentName: "demo-agent", cwd: "/work/one", turn: { phase: "running" } },
      { chatId: "two", agentName: "other", cwd: "/work/two", sessionTitle: "Agent title" },
    ]);
    titles.set("one", "Mine");
    const presentation = createRootsPresentation({ runtime, displayNameFor: () => "Demo Agent" });
    const snapshot = presentation.snapshot();
    assert.ok(snapshot !== undefined);
    assert.deepEqual(snapshot.cards.map((card) => card.chatId), ["one", "two"]);
    assert.deepEqual(snapshot.cards.map((card) => card.title), ["Mine", "Agent title"]);
    assert.deepEqual(snapshot.cards.map((card) => card.directoryLabel), ["one", "two"]);
    assert.deepEqual(snapshot.counts, { open: 2, working: 1 });
    assert.equal(snapshot.emptyBody, "Open conversations appear here.");
  });

  it("never projects a discovery operation: only facts membership becomes a card", () => {
    const { runtime } = fakeRuntime(
      [{ chatId: "root-1" }],
      [{ chatId: "discovery-1", agentName: "demo-agent" }],
    );
    const presentation = createRootsPresentation({ runtime });
    const snapshot = presentation.snapshot();
    assert.ok(snapshot !== undefined);
    assert.deepEqual(snapshot.cards.map((card) => card.chatId), ["root-1"]);
    assert.equal(JSON.stringify(snapshot).includes("discovery-1"), false);
  });

  it("puts the scheduled count on a card only when there are some", () => {
    const { runtime } = fakeRuntime([
      { chatId: "one", scheduled: 2 },
      { chatId: "two", cwd: "/work/two" },
    ]);
    const presentation = createRootsPresentation({ runtime });
    const snapshot = presentation.snapshot();
    assert.ok(snapshot !== undefined);
    const cards = snapshot.cards as unknown as readonly { scheduled?: number }[];
    assert.equal(cards[0]!.scheduled, 2);
    assert.equal("scheduled" in cards[1]!, false);
  });

  it("dedups identical successive snapshots and re-projects changed content", () => {
    const { runtime, titles } = fakeRuntime([{ chatId: "one" }]);
    const presentation = createRootsPresentation({ runtime });
    assert.ok(presentation.snapshot() !== undefined, "first snapshot is published");
    assert.equal(presentation.snapshot(), undefined, "identical content posts once");

    titles.set("one", "Renamed");
    const renamed = presentation.snapshot();
    assert.ok(renamed !== undefined);
    assert.equal(renamed.cards[0].title, "Renamed");
    assert.equal(presentation.snapshot(), undefined);

    presentation.noteAppend("one", 3, "i3");
    const unread = presentation.snapshot();
    assert.ok(unread !== undefined);
    assert.equal(unread.cards[0].unread, true);
    presentation.ack("one", 3);
    assert.ok(presentation.snapshot() !== undefined);
    assert.equal(presentation.snapshot(), undefined);
  });

  it("never clears unread by presenting; only an ack up to a revision does", () => {
    const { runtime } = fakeRuntime([{ chatId: "one" }, { chatId: "two" }]);
    let selected: "one" | "two" = "two";
    const presentation = createRootsPresentation({
      runtime,
      selection: () => ({ t: "conversation", chatId: selected }),
    });
    assert.ok(presentation.snapshot() !== undefined);

    // An append marks the root unread for this connection.
    presentation.noteAppend("one", 3, "i3");
    const unread = presentation.snapshot();
    assert.ok(unread !== undefined);
    assert.equal(unread.cards.find(card => card.chatId === "one")!.unread, true);
    assert.deepEqual(presentation.firstUnseen("one"), { itemId: "i3", revision: 3 });

    // Presenting it is not a read: a selection change leaves the state alone.
    selected = "one";
    const presented = presentation.snapshot();
    assert.ok(presented !== undefined);
    assert.equal(presented.cards.find(card => card.chatId === "one")!.unread, true, "presentation never clears unread");
    assert.deepEqual(presentation.firstUnseen("one"), { itemId: "i3", revision: 3 });

    // The ack clears the root and the marker; an older late ack changes nothing.
    assert.deepEqual(presentation.ack("one", 3), { changed: true, firstUnseen: undefined });
    const cleared = presentation.snapshot();
    assert.ok(cleared !== undefined);
    assert.equal(cleared.cards.find(card => card.chatId === "one")!.unread, false);
    assert.equal(presentation.firstUnseen("one"), undefined);
    assert.deepEqual(presentation.ack("one", 2), { changed: false, firstUnseen: undefined });
    assert.equal(presentation.snapshot(), undefined);
  });

  it("prunes a root's read state with the other per-connection transients", () => {
    const { runtime, facts } = fakeRuntime([{ chatId: "one" }, { chatId: "gone" }]);
    const presentation = createRootsPresentation({ runtime });
    assert.ok(presentation.snapshot() !== undefined);
    presentation.noteAppend("gone", 5, "i5");
    assert.deepEqual(presentation.firstUnseen("gone"), { itemId: "i5", revision: 5 });

    facts.splice(1, 1);
    const withoutGone = presentation.snapshot();
    assert.ok(withoutGone !== undefined);
    assert.deepEqual(withoutGone.cards.map(card => card.chatId), ["one"]);
    assert.equal(presentation.firstUnseen("gone"), undefined, "membership removal prunes the read state");

    // Re-adding the root starts unread-free: the old watermark is gone.
    facts.push({
      chatId: "gone",
      agentName: "demo-agent",
      cwd: "/work/gone",
      ordinal: 2,
      state: { lifecycle: { phase: "ready" }, turn: { phase: "idle" }, creatingSession: false, turnIdentity: { status: "absent" } },
      pendingInteractions: [],
    });
    assert.equal(presentation.firstUnseen("gone"), undefined);
  });

  it("browser signing-in detail is the in-page instruction (O3)", () => {
    const { runtime } = fakeRuntime([{ chatId: "auth", lifecycle: { phase: "authenticating" } }]);
    const presentation = createRootsPresentation({ runtime });
    const snapshot = presentation.snapshot();
    assert.ok(snapshot !== undefined);
    assert.equal(snapshot.cards[0].primary, "signing-in");
    assert.equal(snapshot.cards[0].detail, "Open this conversation to sign in.");
  });

  it("projects the shared creatingSession fact as Creating session / Preparing the first message", () => {
    const { runtime } = fakeRuntime([{ chatId: "first", binding: provisionalBinding(), creatingSession: true }]);
    const presentation = createRootsPresentation({ runtime });
    const snapshot = presentation.snapshot();
    assert.ok(snapshot !== undefined);
    assert.equal(snapshot.cards[0].primary, "creating-session");
    assert.equal(snapshot.cards[0].detail, "Preparing the first message");
  });

  it("projects no creating-session state before the state fact arrives or when it is false", () => {
    const { runtime } = fakeRuntime([
      { chatId: "unset", binding: provisionalBinding(), stateUndelivered: true },
      { chatId: "false", binding: provisionalBinding(), creatingSession: false },
    ]);
    const presentation = createRootsPresentation({ runtime });
    const snapshot = presentation.snapshot();
    assert.ok(snapshot !== undefined);
    assert.deepEqual(snapshot.cards.map((card) => card.primary), ["ready", "ready"]);
  });

  it("keeps stop and failure precedence over the shared creatingSession fact", () => {
    const { runtime } = fakeRuntime([
      { chatId: "stopping", creatingSession: true },
      {
        chatId: "failed",
        cwd: "/work/failed",
        binding: { state: "failed-open", reason: "error", intent: { kind: "first-send" } },
        creatingSession: true,
      },
    ]);
    const presentation = createRootsPresentation({ runtime });
    presentation.markStopping("stopping");
    const snapshot = presentation.snapshot();
    assert.ok(snapshot !== undefined);
    assert.deepEqual(snapshot.cards.map((card) => card.primary), ["stopping", "session-creation-failed"]);
  });

  it("captures the pre-removal order and exposes attention inputs", () => {
    const { runtime } = fakeRuntime([
      { chatId: "one", ordinal: 1 },
      { chatId: "two", ordinal: 2 },
    ]);
    const presentation = createRootsPresentation({ runtime });
    presentation.snapshot();
    assert.deepEqual(presentation.order(), ["one", "two"]);
    assert.deepEqual(presentation.attention().map((input) => input.chatId), ["one", "two"]);
  });
});

// --- Real server: two connections, two roots, one title store ----------------

type SnapshotFrame = Frame & { snapshot: { cards: Array<Record<string, unknown>>; counts: Record<string, unknown> } };


async function rootsServer() {
  let projectDir = "";
  const runtime = await startIsolatedStandalone({
    port: 0,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root, projectDir: makeProjectDir }) => {
      projectDir = await makeProjectDir();
      const agentDefinition = (displayName: string) => ({ command: process.execPath, args: [SMOKE_AGENT], displayName });
      await writeFile(join(root, "agents.json"), JSON.stringify({ one: agentDefinition("Agent One"), two: agentDefinition("Agent Two") }));
    },
  });
  try {
    const url = new URL(runtime.url);
    const origin = url.origin;
    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ token: url.hash.slice(1) }),
    });
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const response = await fetch(`${origin}/api/projects/select`, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ directory: projectDir }),
    });
    const selected = JSON.parse(await response.text()) as { projectId: string };
    return { runtime, origin, cookie, projectId: selected.projectId, dispose: runtime.dispose };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

async function launch(client: WsClient, projectId: string, name: string): Promise<{ chatId: string }> {
  const from = client.frames.length;
  client.send({ command: "welcome/click", projectId, name });
  const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", `${name} consent`, from);
  const acceptedFrom = client.frames.length;
  client.send({ command: "consent/accept", projectId, chatId: consent.chatId });
  const chat = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", `${name} show-chat`, acceptedFrom);
  return { chatId: chat.chatId as string };
}

describe("roots wire (47-04, NAV-02/NAV-03)", () => {
  it("two live roots produce one truthful creation-order frame and a rename broadcast to both connections", async function () {
    this.timeout(60_000);
    const server = await rootsServer();
    const clientA = await connectClient(server.origin, server.cookie);
    const clientB = await connectClient(server.origin, server.cookie);
    try {
      const one = await launch(clientA, server.projectId, "one");
      const two = await launch(clientB, server.projectId, "two");

      const twoCards = (frame: Frame): boolean =>
        frame.t === "overview" && (frame as SnapshotFrame).snapshot.cards.length === 2;
      const frameA = await clientA.waitFor(twoCards, "A two-card overview") as SnapshotFrame;
      const frameB = await clientB.waitFor(twoCards, "B two-card overview") as SnapshotFrame;
      for (const frame of [frameA, frameB]) {
        const cards = frame.snapshot.cards;
        assert.deepEqual(cards.map(card => card.chatId), [one.chatId, two.chatId], "stable creation order");
        assert.deepEqual(cards.map(card => card.agentKey), ["one", "two"]);
        assert.equal(frame.snapshot.counts.open, 2);
        assert.ok(typeof frame.snapshot.cards[0].title === "string");
      }

      // 47-04 (NAV-03): one runtime write reaches every bound connection.
      const runtime = server.runtime.server.projects.get(server.projectId);
      assert.ok(runtime !== undefined);
      const fromA = clientA.frames.length;
      const fromB = clientB.frames.length;
      runtime!.titles().setTitle(one.chatId, "Renamed");

      const renamed = (frame: Frame): boolean =>
        frame.t === "overview" &&
        (frame as SnapshotFrame).snapshot.cards.some(card => card.chatId === one.chatId && card.title === "Renamed");
      const renameA = await clientA.waitFor(renamed, "A rename overview", fromA) as SnapshotFrame;
      const renameB = await clientB.waitFor(renamed, "B rename overview", fromB) as SnapshotFrame;
      for (const frame of [renameA, renameB]) {
        const card = frame.snapshot.cards.find(candidate => candidate.chatId === one.chatId)!;
        assert.equal(card.agentKey, "one", "identity unchanged");
        assert.equal(frame.snapshot.cards.find(candidate => candidate.chatId === two.chatId)!.title, "Conversation 2");
      }
    } finally {
      clientA.ws.terminate();
      clientB.ws.terminate();
      await server.dispose();
    }
  });
});
