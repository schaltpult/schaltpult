// W4 S-4 characterisation: every site that assembles the sendNowOffered /
// sendNowDefault facts, before the projection is unified in chatSemantics.

import assert from "node:assert/strict";
import { projectQueuedPrompts, projectTurn } from "../src/presentation/chatSemantics.js";
import { createPanelPresentation, type PanelPresentationCtx } from "../src/vscode/panelPresentation.js";
import { createChatSurfacePresentation, type ChatSurfacePresentationCtx } from "../src/server/chatSurfacePresentation.js";
import {
  createFactsSubscription,
  createFactsSubscriptionState,
  type FactsSubscriptionCtx,
} from "../src/server/factsSubscription.js";
import { completeChat } from "./support/fakeChat.js";
import { loadHostPanel, startChat, flushTwice } from "./support/panelHostHarness.js";
import { createFakeProject, createFakeProjects, startFakeChannel } from "./support/fakeRootChannel.js";
import { resolveEffectiveSettings } from "../src/server/settings.js";

describe("w4 sendNow facts characterisation", () => {
  it("chatSemantics projectTurn/projectQueuedPrompts copy the offered/default flags as booleans", () => {
    const cases: Array<{ offered?: boolean; dflt?: boolean }> = [
      {},
      { offered: true },
      { dflt: true },
      { offered: true, dflt: true },
      { offered: false, dflt: false },
    ];
    for (const c of cases) {
      const turn = projectTurn("c", {
        turn: { phase: "idle" },
        lifecycle: { phase: "ready" },
        ...(c.offered !== undefined ? { sendNowOffered: c.offered } : {}),
        ...(c.dflt !== undefined ? { sendNowDefault: c.dflt } : {}),
      }, null);
      assert.equal(turn.sendNowOffered, c.offered === true);
      assert.equal(turn.sendNowDefault, c.dflt === true);
      const queued = projectQueuedPrompts("c", { count: 0, items: [] }, {
        sendNowOffered: c.offered === true,
        sendNowDefault: c.dflt === true,
      });
      assert.equal(queued.sendNowOffered, c.offered === true);
      assert.equal(queued.sendNowDefault, c.dflt === true);
    }
  });

  it("panelPresentation postTurn prefers the state facts and falls back to the chat read", () => {
    const run = (
      chat: { offered?: boolean | undefined; dflt?: boolean | undefined } | undefined,
      state: { sendNowOffered?: boolean; sendNowDefault?: boolean },
    ) => {
      const frames: Array<Record<string, unknown>> = [];
      const chatObject = chat === undefined ? undefined : {
        sendNowOffered: () => chat.offered as boolean,
        sendNowDefault: () => chat.dflt as boolean,
      };
      const presentation = createPanelPresentation({
        deps: {
          registry: { get: (id: string) => (id === "c" && chatObject !== undefined ? { chat: chatObject } : undefined) },
          setTurnInProgress: () => {},
        },
        coordinator: { snapshot: () => ({ cards: [] }) },
        hadBackground: new Set<string>(),
        post: (frame: Record<string, unknown>) => frames.push(frame),
        headerOf: () => null,
      } as unknown as PanelPresentationCtx);
      presentation.postTurn("c", {
        lifecycle: { phase: "ready" },
        turn: { phase: "idle" },
        ...state,
      } as never);
      return frames[0]!;
    };
    assert.equal(run({ offered: true, dflt: true }, {}).sendNowOffered, true);
    assert.equal(run({ offered: true, dflt: true }, {}).sendNowDefault, true);
    assert.equal(run({ offered: false, dflt: true }, {}).sendNowOffered, false);
    assert.equal(run({ offered: false, dflt: true }, {}).sendNowDefault, true);
    assert.equal(run(undefined, {}).sendNowOffered, false);
    assert.equal(run(undefined, {}).sendNowDefault, false);
    assert.equal(run({ offered: true, dflt: true }, { sendNowOffered: false }).sendNowOffered, false);
    assert.equal(run({ offered: true, dflt: true }, { sendNowOffered: false }).sendNowDefault, true);
    assert.equal(run({ offered: false, dflt: false }, { sendNowOffered: true, sendNowDefault: true }).sendNowOffered, true);
    assert.equal(run({ offered: false, dflt: false }, { sendNowOffered: true, sendNowDefault: true }).sendNowDefault, true);
    assert.equal(run({ offered: undefined, dflt: undefined }, {}).sendNowOffered, false);
    assert.equal(run({ offered: undefined, dflt: undefined }, {}).sendNowDefault, false);
    assert.equal(run({ offered: true, dflt: false }, { sendNowOffered: undefined, sendNowDefault: undefined }).sendNowOffered, true);
  });

  it("chatSurfacePresentation postMetaTail projects the chat getters", () => {
    const run = (offered: boolean | undefined, dflt: boolean | undefined) => {
      const frames: Array<Record<string, unknown>> = [];
      const chat = completeChat<Record<string, unknown>>({
        latestUsage: () => null,
        availableCommands: () => null,
        sessionOptions: () => undefined,
        autoApprove: () => false,
        queuedProjection: () => ({ count: 0, items: [] }),
        sendNowOffered: () => offered as boolean,
        sendNowDefault: () => dflt as boolean,
      });
      const entry = { chatId: "c", agentName: "agent", cwd: "/w", chat };
      const app = { registry: { get: (id: string) => (id === "c" ? entry : undefined) } };
      const runtime = { projectId: "p1", application: () => app };
      const presentation = createChatSurfacePresentation({
        conn: {} as never,
        post: (frame: Record<string, unknown>) => frames.push(frame),
        pendingRuntime: () => runtime,
        headerOf: () => null,
        cachedOptionsFor: () => undefined,
        cachedCommandsFor: () => undefined,
        hiddenOptionsOf: () => undefined,
        favoritesFor: () => ({}),
        postFailedWork: () => {},
        postRecovery: () => {},
        postRestart: () => {},
        postAttachments: () => {},
        postTurnHealthNow: () => {},
      } as unknown as ChatSurfacePresentationCtx);
      presentation.postMetaTail("c");
      return frames.find((frame) => frame.t === "queued-prompts")!;
    };
    assert.deepEqual(run(true, true), {
      t: "queued-prompts", chatId: "c", count: 0, items: [], sendNowOffered: true, sendNowDefault: true,
    });
    assert.deepEqual(run(true, false), {
      t: "queued-prompts", chatId: "c", count: 0, items: [], sendNowOffered: true, sendNowDefault: false,
    });
    assert.deepEqual(run(false, true), {
      t: "queued-prompts", chatId: "c", count: 0, items: [], sendNowOffered: false, sendNowDefault: true,
    });
    assert.deepEqual(run(undefined, undefined), {
      t: "queued-prompts", chatId: "c", count: 0, items: [], sendNowOffered: false, sendNowDefault: false,
    });
  });

  it("factsSubscription onQueuedChange projects the chat getters and tolerates an absent chat", () => {
    const run = (chat: { offered: boolean | undefined; dflt: boolean | undefined } | undefined) => {
      const frames: Array<Record<string, unknown>> = [];
      const chatObject = chat === undefined ? undefined : {
        sendNowOffered: () => chat.offered as boolean,
        sendNowDefault: () => chat.dflt as boolean,
      };
      const runtime = {
        projectId: "p1",
        onFailedWorkChange: () => () => {},
        onQueuedReceipt: () => () => {},
      };
      let listener: ((event: unknown) => void) | undefined;
      const app = {
        facts: {
          subscribe: (callback: (event: unknown) => void) => {
            listener = callback;
            return () => {};
          },
        },
        registry: { get: (id: string) => (id === "c" && chatObject !== undefined ? { chat: chatObject } : undefined) },
      };
      const ctx = {
        conn: {
          lease: "active",
          boundProjectId: undefined,
          view: "show-chat",
          focusedChatId: "c",
          context: undefined,
        },
        deps: { projects: { get: () => runtime }, projectEvents: {}, catalogFor: () => [] },
        tabId: "tab",
        agentsSession: { onFactsChanged: () => {}, clearStatuses: () => {} },
        recoveryCtl: {},
        presenter: {},
        deliveries: new Map(),
        loadOverlays: new Map(),
        seenOpenInFlight: new Set(),
        hadBackground: new Set(),
        childExpansion: {},
        idleGroupExpansion: {},
        childState: {},
        post: (frame: Record<string, unknown>) => frames.push(frame),
        send: () => {},
        port: { scheduleRoots: () => {} },
      } as unknown as FactsSubscriptionCtx;
      const facts = createFactsSubscription(ctx, createFactsSubscriptionState());
      facts.ensureFactsSubscribed(runtime as never, app as never);
      listener!({
        type: "aggregate",
        chatId: "c",
        seam: "onQueuedChange",
        args: [{ count: 1, items: [], lastDelta: "enqueued" }],
      });
      return frames.find((frame) => frame.t === "queued-prompts")!;
    };
    assert.equal(run({ offered: true, dflt: false }).sendNowOffered, true);
    assert.equal(run({ offered: true, dflt: false }).sendNowDefault, false);
    assert.equal(run({ offered: false, dflt: true }).sendNowOffered, false);
    assert.equal(run({ offered: false, dflt: true }).sendNowDefault, true);
    assert.equal(run(undefined).sendNowOffered, false);
    assert.equal(run(undefined).sendNowDefault, false);
    assert.equal(run({ offered: undefined, dflt: undefined }).sendNowOffered, false);
    assert.equal(run({ offered: undefined, dflt: undefined }).sendNowDefault, false);
  });

  it("panel postQueuedPrompts projects the live chat getters on a queued change", async () => {
    const h = loadHostPanel(() => ({}));
    try {
      const chatId = await startChat(h);
      const chat = h.registry.get(chatId)!.chat;
      const pushQueued = () => {
        const last = h.posts.filter((frame) => frame.t === "queued-prompts" && frame.chatId === chatId).at(-1)!;
        return last;
      };
      chat.enqueuePrompt("first");
      await flushTwice();
      const initial = pushQueued();
      assert.equal(initial.sendNowOffered, false);
      assert.equal(initial.sendNowDefault, false);

      Object.assign(chat, { sendNowOffered: () => true, sendNowDefault: () => false });
      chat.enqueuePrompt("second");
      await flushTwice();
      const offered = pushQueued();
      assert.equal(offered.sendNowOffered, true);
      assert.equal(offered.sendNowDefault, false);

      Object.assign(chat, { sendNowOffered: () => false, sendNowDefault: () => true });
      chat.enqueuePrompt("third");
      await flushTwice();
      const dflt = pushQueued();
      assert.equal(dflt.sendNowOffered, false);
      assert.equal(dflt.sendNowDefault, true);
    } finally {
      h.dispose();
    }
  });

  it("server channel postQueuedPrompts projects the live chat getters on a settings re-push", async () => {
    let stored: "queue" | "sendNow" = "queue";
    const project = createFakeProject(
      "p1",
      [{ chatId: "a", turnPhase: "running", sendNowOffered: true, sendNowDefault: false }],
      { stateFacts: true },
    );
    const channel = await startFakeChannel(createFakeProjects(project), {
      settings: {
        resolve: (projectId) => resolveEffectiveSettings({
          global: {},
          project: projectId === "p1" ? { busySendMode: stored } : {},
        }),
        save: async (request) => {
          if (request.key === "busySendMode") {
            stored = request.value === "sendNow" ? "sendNow" : "queue";
            project.setRootState("a", { sendNowOffered: false, sendNowDefault: stored === "sendNow" });
          }
          return { ok: true, entryRevision: "rev-1", revision: "rev-1", created: false };
        },
        remove: async () => ({ ok: true, entryRevision: null, revision: "rev-1", created: false }),
        refreshInactivity: () => {},
      },
    });
    const client = await channel.connect();
    try {
      client.send({ command: "overview/activate", projectId: "p1", chatId: "a" });
      const initial = await client.waitFor((frame) => frame.t === "queued-prompts" && frame.chatId === "a", "initial queue");
      assert.equal(initial.sendNowOffered, true);
      assert.equal(initial.sendNowDefault, false);

      const from = client.frames.length;
      client.send({
        command: "settings/save",
        projectId: "p1",
        scope: "project",
        key: "busySendMode",
        value: "sendNow",
        expectedRevision: null,
      });
      await client.waitFor((frame) => frame.t === "settings/saved", "saved", from);
      const repushed = await client.waitFor(
        (frame) => frame.t === "queued-prompts" && frame.chatId === "a" && frame.sendNowDefault === true,
        "repushed queue",
        from,
      );
      assert.equal(repushed.sendNowOffered, false);
      assert.equal(repushed.sendNowDefault, true);
    } finally {
      client.close();
      await channel.close();
    }
  });
});
