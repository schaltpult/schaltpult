// P-1 characterisation: the PanelHostState the browser channel builds for a
// fixed set of fixtures, frozen as JSON. The refactor that moves the projection
// into one shared function must leave every fixture byte-identical.
//
// In-process channel fixtures use the fake runtime; the two child fixtures use
// the real server and the real subagent fixture agent, because a child node,
// its retirement and its pending card exist only there.
// Regenerate only on purpose: ACP_UPDATE_HOST_STATE_GOLDEN=1.

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import type { TimelineItem } from "../src/timeline/types.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import {
  checkHostStateGolden,
  frozenJson,
  goldenFixtureNames,
  PROBE_COMMAND,
  probeServerHostState,
} from "./support/hostStateProbe.js";
import {
  createFakeProject,
  createFakeProjects,
  startFakeChannel,
  type FakeClient,
  type FakeRoot,
  type FakeProjectOptions,
} from "./support/fakeRootChannel.js";
import {
  announcedChildId,
  startReadyChild,
  promptAndAwaitMarker,
  type ChildClient,
  type ChildServer,
} from "./support/childServerHarness.js";
import { delay } from "./support/ticks.js";

const seen: string[] = [];

type Sender = { send(message: Record<string, unknown>): void };

/** The state the channel builds right now: one refused probe command, recorded at the authority. */
async function freeze(
  name: string,
  client: Sender,
  projectId: string,
  ids: Record<string, string> = {},
  until: (state: PanelHostState) => boolean = () => true,
): Promise<void> {
  const probe = probeServerHostState();
  let state: PanelHostState | undefined;
  try {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const before = probe.states.length;
      client.send({ ...PROBE_COMMAND, projectId });
      for (let wait = 0; wait < 100 && probe.states.length === before; wait += 1) await delay(10);
      state = probe.states.at(-1);
      if (state !== undefined && until(state)) break;
      await delay(50);
    }
  } finally {
    probe.restore();
  }
  assert.ok(state !== undefined && until(state), "the channel built the awaited host state");
  seen.push(name);
  await checkHostStateGolden("server", name, frozenJson(state, ids));
}

const TOOL_ITEM: TimelineItem = {
  type: "tool",
  id: "row-1",
  toolCallId: "tool-1",
  title: "",
  kind: "other",
  status: "done",
  content: "",
  html: "",
  rawInput: "input",
  canCancel: true,
  locations: [{ path: "/work/a/a.ts", line: 3 }],
  diffs: [{ path: "a.ts", oldText: "old", newText: "new", oldTruncated: false, newTruncated: false, oldHtml: "old", newHtml: "new", previewHtml: "" }],
};

const AGENT: CatalogEntry = { name: "agent", agentDefinition: { command: "/bin/agent", args: [] } } as CatalogEntry;

/** One in-process connection focused on `focus` (or unfocused), frozen once. */
async function fakeFixture(
  name: string,
  roots: readonly FakeRoot[],
  options: { focus?: string; project?: FakeProjectOptions; channel?: Parameters<typeof startFakeChannel>[1]; ids?: Record<string, string>; prepare?: (client: FakeClient) => Promise<void>; until?: (state: PanelHostState) => boolean } = {},
): Promise<void> {
  const project = createFakeProject("p1", roots, { stateFacts: true, ...options.project });
  const channel = await startFakeChannel(createFakeProjects(project), options.channel);
  const client = await channel.connect();
  try {
    if (options.focus !== undefined) {
      const from = client.frames.length;
      client.send({ command: "overview/activate", projectId: "p1", chatId: options.focus });
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === options.focus, `show-chat ${options.focus}`, from);
    }
    if (options.prepare !== undefined) await options.prepare(client);
    await freeze(name, client, "p1", options.ids ?? {}, options.until);
  } finally {
    client.close();
    await channel.close();
  }
}

describe("P-1 server hostState characterisation", function () {
  this.timeout(30_000);

  after(async () => {
    const recorded = await goldenFixtureNames("server");
    assert.deepEqual([...recorded].sort(), [...seen].sort(), "every golden fixture is exercised and none is stale");
  });

  it("welcome, no chat", async () => {
    await fakeFixture("welcome", [{ chatId: "a" }]);
  });

  it("show-chat live: ready chat with a root card, a stored tool item and session options", async () => {
    await fakeFixture("show-chat-live", [{
      chatId: "a",
      pending: true,
      items: [TOOL_ITEM],
      sessionOptions: { source: "modes", currentId: "ask", available: [{ id: "ask", name: "Ask" }, { id: "code", name: "Code" }] },
    }], { focus: "a" });
  });

  it("show-chat crashed", async () => {
    await fakeFixture("show-chat-crashed", [{ chatId: "a", lifecyclePhase: "crashed" }], { focus: "a" });
  });

  it("show-chat error", async () => {
    await fakeFixture("show-chat-error", [{ chatId: "a", lifecyclePhase: "error" }], { focus: "a" });
  });

  it("show-chat closed lifecycle", async () => {
    await fakeFixture("show-chat-closed", [{ chatId: "a", lifecyclePhase: "closed" }], { focus: "a" });
  });

  it("show-chat auth-required with a sign-in flow", async () => {
    await fakeFixture("show-chat-auth-required", [{ chatId: "a", lifecyclePhase: "auth-required" }], {
      focus: "a",
      project: { auth: { state: "waiting-pick", methodIds: ["method-1", "method-2"] } },
    });
  });

  it("show-chat with a failed-open binding (recovery gate)", async () => {
    await fakeFixture("show-chat-recovery-gate", [{
      chatId: "a",
      binding: { state: "failed-open", reason: "error", intent: { kind: "reconnect-restore" } },
    }], { focus: "a" });
  });

  it("two roots open: membership lists both, focus on the second", async () => {
    await fakeFixture("two-roots", [{ chatId: "a" }, { chatId: "b", pending: true }], { focus: "b" });
  });

  it("consent view over a pending launch", async () => {
    await fakeFixture("consent", [], {
      project: { catalog: [AGENT], consentGranted: false },
      channel: { catalogFor: () => [AGENT] },
      prepare: async client => {
        const from = client.frames.length;
        client.send({ command: "welcome/click", projectId: "p1", name: "agent" });
        await client.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent view", from);
      },
    });
  });

  describe("real server, real child", function () {
    this.timeout(120_000);
    let server: ChildServer | undefined;
    let client: ChildClient | undefined;
    let chatId = "";

    beforeEach(async () => {
      ({ server, client, chatId } = await startReadyChild());
    });

    afterEach(async () => {
      client?.ws.close();
      await server?.dispose();
      client = undefined;
      server = undefined;
    });

    const send = (command: string, extra: Record<string, unknown> = {}): void => {
      assert.ok(client !== undefined && server !== undefined);
      client.send({ command, projectId: server.project.projectId, chatId, ...extra });
    };

    const selectChild = async (childId: string): Promise<void> => {
      assert.ok(client !== undefined);
      const from = client.frames.length;
      send("child/select", { childId });
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId, "the child view", from, 20_000);
    };

    it("show-child on a live child with a pending child card", async () => {
      assert.ok(client !== undefined && server !== undefined);
      await promptAndAwaitMarker(server, client, send, "child:permission:one", "child-permission:Researcher", false);
      const childId = await announcedChildId(client, chatId, "Researcher", 0, 30_000);
      await selectChild(childId);
      const card = await client.waitFor(
        frame => frame.t === "interactions" && (frame.interactions as { childId?: string }[] | undefined)?.some(entry => entry.childId === childId) === true,
        "the child permission card",
        0,
        30_000,
      );
      const interactionId = String((card.interactions as { interactionId: string }[])[0]!.interactionId);
      await freeze("show-child-live", client, server.project.projectId, { [chatId]: "<chat>", [childId]: "<child>", [interactionId]: "<interaction>" }, state => state.view === "show-child" && state.pendingInteractions.length === 1);
      await writeFile(server.releasePath, "go");
    });

    it("show-child on a historical child after the agent crashed, then the crashed root", async () => {
      assert.ok(client !== undefined && server !== undefined);
      await promptAndAwaitMarker(server, client, send, "child:recovery", "child-recovery:ready", true);
      const childId = await announcedChildId(client, chatId, "Reader", 0, 30_000);
      await selectChild(childId);
      const rootFrom = client.frames.length;
      send("child/select");
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the root view", rootFrom, 20_000);
      send("chat/send", { text: "child:crash" });
      await server.waitForChildMarker(lines => lines.includes("child-crash"), "the crash trigger", 20_000);
      await selectChild(childId);
      await client.waitFor(frame => frame.t === "child-facts" && frame.childId === childId && frame.historical === true, "historical child facts", 0, 20_000);
      await delay(200);
      const ids = { [chatId]: "<chat>", [childId]: "<child>" };
      await freeze("show-child-historical", client, server.project.projectId, ids, state => state.view === "show-child");
      const backFrom = client.frames.length;
      send("child/select");
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the root view again", backFrom, 20_000);
      await freeze("show-chat-crashed-real", client, server.project.projectId, ids, state => state.view === "show-chat" && state.crashed);
    });
  });
});
