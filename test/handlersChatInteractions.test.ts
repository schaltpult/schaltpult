// 8E2 (R-1): chat answer/form/auto-approve/auth handler unit tests through a
// fake ctx, including the defensive refusal arms the authority normally hides.

import assert from "node:assert/strict";
import { createViewContext } from "../src/application/viewContext.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import { createProjectEvents, type ProjectTabOriginEvent } from "../src/server/projectEvents.js";
import { createFakeProject, createFakeProjects, type FakeRoot } from "./support/fakeRootChannel.js";
import {
  createChatInteractionsHandlers,
  type ChatInteractionsHandlers,
  type ChatInteractionsHandlersCtx,
} from "../src/server/handlers/chatInteractions.js";
import type { PendingInteraction } from "../src/wire/interactionTypes.js";
import { createRecordingLog, type RecordedLogLine } from "./support/recordingLog.js";

const PERMISSION: PendingInteraction = {
  kind: "permission",
  requestId: "req-1",
  title: "",
  toolKind: "",
  rawInput: "",
  locations: [],
  options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
  interactionId: "i-1",
};

const FORM: PendingInteraction = {
  kind: "elicitation",
  requestId: "req-2",
  mode: "form",
  message: "",
  fields: [],
  required: [],
  interactionId: "i-2",
};

const URL_CARD: PendingInteraction = {
  kind: "elicitation",
  requestId: "req-3",
  mode: "url",
  message: "",
  url: "https://example.com/authorize",
  interactionId: "i-3",
};

type Fixture = {
  handlers: ChatInteractionsHandlers;
  frames: unknown[];
  logs: string[];
  entries: RecordedLogLine[];
  stale: Array<{ chatId: string; childId: string | undefined }>;
  pushes: Array<{ chatId: string; childId: string | undefined }>;
  authCards: Array<{ chatId: string; state: string | undefined }>;
  published: ProjectTabOriginEvent[];
  effects: ReturnType<typeof createFakeProject>["effects"];
  viewContext: ReturnType<typeof createViewContext>;
  flush(): Promise<void>;
};

function fixture(roots: readonly FakeRoot[] = [], options: Parameters<typeof createFakeProject>[2] = {}): Fixture {
  const project = createFakeProject("p1", roots, options);
  const projects = createFakeProjects(project);
  const viewContext = createViewContext();
  const frames: unknown[] = [];
  const recording = createRecordingLog();
  const stale: Array<{ chatId: string; childId: string | undefined }> = [];
  const pushes: Array<{ chatId: string; childId: string | undefined }> = [];
  const authCards: Array<{ chatId: string; state: string | undefined }> = [];
  const published: ProjectTabOriginEvent[] = [];
  const events = createProjectEvents();
  events.subscribe("p1", event => { if (event.t === "tab/origin") published.push(event); });
  const pending: Promise<unknown>[] = [];
  const ctx: ChatInteractionsHandlersCtx = {
    deps: { projects },
    projectEvents: events,
    tabId: "tab-1",
    send: message => { frames.push(message); },
    log: recording.log,
    runSafely: (_label, work) => { pending.push(work); },
    authorizedRuntime: projectId => {
      const runtime = projects.get(projectId);
      if (runtime === undefined) throw new Error("unknown project");
      return runtime;
    },
    postChildStaleNotice: (chatId, childId) => { stale.push({ chatId, childId }); },
    postInteractions: (chatId, childId) => { pushes.push({ chatId, childId }); },
    postAuthCard: (chatId, description) => { authCards.push({ chatId, state: description?.state }); },
    state: { viewContext },
  };
  return {
    handlers: createChatInteractionsHandlers(ctx),
    frames,
    get logs() { return recording.lines(); },
    entries: recording.entries,
    stale,
    pushes,
    authCards,
    published,
    effects: project.effects,
    viewContext,
    flush: async () => { await Promise.all(pending); },
  };
}

function answerTarget(chatId = "chat-1", childId?: string): Extract<AuthorizedCommand, { command: "chat/permission-answer" }>["target"] {
  return { kind: "answer", projectId: "p1", chatId, requestId: "req-1", generation: 1, ...(childId !== undefined ? { childId } : {}) };
}

describe("8E2 chatInteractions handlers", () => {
  it("settles a pending permission answer and publishes the answered origin", () => {
    const fx = fixture([{ chatId: "chat-1", cards: [PERMISSION] }]);
    fx.handlers.handle({
      command: "chat/permission-answer",
      target: answerTarget(),
      intent: { command: "chat/permission-answer", chatId: "chat-1", interactionId: "i-1", optionId: "allow" },
    });
    assert.deepEqual(fx.published.map(event => event.kind), ["answered"]);
    assert.deepEqual(fx.stale, []);
  });

  it("answers a stale permission card with the child-only notice and changes nothing", () => {
    const fx = fixture([{ chatId: "chat-1" }]);
    fx.handlers.handle({
      command: "chat/permission-answer",
      target: answerTarget(),
      intent: { command: "chat/permission-answer", chatId: "chat-1", interactionId: "i-1", optionId: "allow" },
    });
    assert.deepEqual(fx.published, []);
    assert.deepEqual(fx.stale, [{ chatId: "chat-1", childId: undefined }]);
  });

  it("accepts a valid form, drops its partial values and publishes the answered origin", () => {
    const fx = fixture([{ chatId: "chat-1", cards: [FORM] }]);
    fx.viewContext.setPartialForm({ kind: "present", chatId: "chat-1", interactionId: "i-2", values: {} });
    fx.handlers.handle({
      command: "chat/elicitation-answer",
      target: answerTarget(),
      intent: { command: "chat/elicitation-answer", chatId: "chat-1", interactionId: "i-2", action: "accept", content: {} },
    });
    assert.deepEqual(fx.published.map(event => event.kind), ["answered"]);
    assert.deepEqual(fx.viewContext.partialForm({ chatId: "chat-1", interactionId: "i-2" }), { kind: "absent" });
  });

  it("treats an accept on a URL card as inert", () => {
    const fx = fixture([{ chatId: "chat-1", cards: [URL_CARD] }]);
    fx.handlers.handle({
      command: "chat/elicitation-answer",
      target: answerTarget(),
      intent: { command: "chat/elicitation-answer", chatId: "chat-1", interactionId: "i-3", action: "accept", content: {} },
    });
    assert.deepEqual(fx.published, []);
    assert.match(fx.logs.join("\n"), /is not a form/);
  });

  it("accepts an opened URL card only, and leaves blocked attempts pending", () => {
    const fx = fixture([{ chatId: "chat-1", cards: [URL_CARD] }]);
    const base = {
      command: "chat/url-open-result" as const,
      target: { kind: "elicitation" as const, projectId: "p1", chatId: "chat-1", interactionId: "i-3", generation: 1 },
    };
    fx.handlers.handle({ ...base, payload: { outcome: "blocked", reason: "popup" } });
    assert.equal(fx.published.length, 0);
    assert.match(fx.logs.join("\n"), /stays pending/);
    fx.handlers.handle({ ...base, payload: { outcome: "opened" } });
    assert.deepEqual(fx.published.map(event => event.kind), ["answered"]);
  });

  it("logs failed url opens at error and blocked ones at warn, with opened unaffected", () => {
    const base = {
      command: "chat/url-open-result" as const,
      target: { kind: "elicitation" as const, projectId: "p1", chatId: "chat-1", interactionId: "i-3", generation: 1 },
    };
    const fx = fixture([{ chatId: "chat-1", cards: [URL_CARD] }]);
    fx.handlers.handle({ ...base, payload: { outcome: "failed", reason: "timeout" } });
    fx.handlers.handle({ ...base, payload: { outcome: "blocked", reason: "popup" } });
    assert.deepEqual(fx.published, []);
    assert.deepEqual(fx.entries.map(entry => entry.level), ["error", "warn"]);
    assert.match(fx.entries[0]!.line, /url open failed \(timeout\)/);
    assert.match(fx.entries[1]!.line, /url open blocked \(popup\)/);

    const opened = fixture([{ chatId: "chat-1", cards: [URL_CARD] }]);
    opened.handlers.handle({ ...base, payload: { outcome: "opened" } });
    assert.deepEqual(opened.published.map(event => event.kind), ["answered"]);
    assert.deepEqual(opened.entries, []);
  });

  it("stores a partial form under the full chat owner", () => {
    const fx = fixture([{ chatId: "chat-1", cards: [FORM] }]);
    fx.handlers.handle({
      command: "chat/partial-form",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      payload: { interactionId: "i-2", values: { name: "x" } },
    });
    assert.deepEqual(fx.viewContext.partialForm({ chatId: "chat-1", interactionId: "i-2" }), {
      kind: "present",
      chatId: "chat-1",
      interactionId: "i-2",
      values: { name: "x" },
    });
  });

  it("answers an unknown partial form with a log only", () => {
    const fx = fixture([{ chatId: "chat-1" }]);
    fx.handlers.handle({
      command: "chat/partial-form",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      payload: { interactionId: "gone", values: {} },
    });
    assert.deepEqual(fx.frames, []);
    assert.match(fx.logs.join("\n"), /not a pending form/);
  });

  it("toggles auto-approve on the owning chat and echoes it", () => {
    const fx = fixture([{ chatId: "chat-1" }]);
    fx.handlers.handle({
      command: "chat/auto-approve-toggle",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      payload: { enabled: true },
    });
    assert.deepEqual(fx.frames, [{ t: "chat/auto-approve", chatId: "chat-1", enabled: true }]);
  });

  it("drives every sign-in command through the live flow", async () => {
    const fx = fixture([{ chatId: "chat-1" }], { auth: { state: "waiting-pick", methodIds: ["method-1"] } });
    fx.handlers.handle({
      command: "chat/auth-pick",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "chat/auth-pick", chatId: "chat-1", methodId: "method-1" },
    });
    fx.handlers.handle({
      command: "chat/auth-cancel",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "chat/auth-cancel", chatId: "chat-1" },
    });
    fx.handlers.handle({
      command: "chat/auth-retry",
      target: { kind: "auth", projectId: "p1", chatId: "chat-1" },
    });
    fx.handlers.handle({ command: "chat/auth-dismiss", target: { kind: "chat", projectId: "p1", chatId: "chat-1" } });
    fx.handlers.handle({ command: "chat/auth-open", target: { kind: "chat", projectId: "p1", chatId: "chat-1" } });
    await fx.flush();
    assert.deepEqual(fx.effects.authCancels, ["chat-1"]);
    assert.equal(fx.authCards.length, 5);
    assert.match(fx.logs.join("\n"), /auth pick ignored/);
    assert.match(fx.logs.join("\n"), /auth-retry refused \(no-flow\)/);
  });

  it("logs every sign-in refusal when the chat has no live flow", () => {
    const fx = fixture([{ chatId: "chat-1" }]);
    fx.handlers.handle({
      command: "chat/auth-pick",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "chat/auth-pick", chatId: "chat-1", methodId: "method-1" },
    });
    fx.handlers.handle({
      command: "chat/auth-cancel",
      target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "chat/auth-cancel", chatId: "chat-1" },
    });
    fx.handlers.handle({ command: "chat/auth-retry", target: { kind: "auth", projectId: "p1", chatId: "chat-1" } });
    fx.handlers.handle({ command: "chat/auth-open", target: { kind: "chat", projectId: "p1", chatId: "chat-1" } });
    assert.deepEqual(fx.authCards, []);
    assert.equal(fx.logs.filter(line => /no live sign-in flow/.test(line)).length, 4);
  });

  it("refuses every answer for an unknown chat with a log", () => {
    const fx = fixture([{ chatId: "chat-1" }]);
    fx.handlers.handle({
      command: "chat/permission-answer",
      target: answerTarget("gone"),
      intent: { command: "chat/permission-answer", chatId: "gone", interactionId: "i-1", optionId: "allow" },
    });
    fx.handlers.handle({
      command: "chat/elicitation-answer",
      target: answerTarget("gone"),
      intent: { command: "chat/elicitation-answer", chatId: "gone", interactionId: "i-1", action: "cancel" },
    });
    fx.handlers.handle({
      command: "chat/url-open-result",
      target: { kind: "elicitation", projectId: "p1", chatId: "gone", interactionId: "i-1", generation: 1 },
      payload: { outcome: "opened" },
    });
    fx.handlers.handle({
      command: "chat/partial-form",
      target: { kind: "chat", projectId: "p1", chatId: "gone" },
      payload: { interactionId: "i-1", values: {} },
    });
    fx.handlers.handle({
      command: "chat/auto-approve-toggle",
      target: { kind: "chat", projectId: "p1", chatId: "gone" },
      payload: { enabled: true },
    });
    assert.equal(fx.logs.filter(line => /for an unknown chat/.test(line)).length, 5);
  });
});
