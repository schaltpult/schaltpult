// 8E2 (R-1): chat composer/attachment/queue/option/anchor/send handler unit
// tests through a fake ctx. The chat/send success path needs the real
// acceptance service and is covered by the existing channel suites.

import assert from "node:assert/strict";
import { createByteOwnership } from "../src/application/byteOwnership.js";
import { projectReceipts } from "../src/application/submissionReceipts.js";
import { createViewContext } from "../src/application/viewContext.js";
import type { MessageCenter } from "../src/messages/messageCenter.js";
import type { UserMessage } from "../src/messages/model.js";
import type { ModelFavoriteSetInput, ModelFavoritesStore } from "../src/server/modelFavoritesStore.js";
import { createProjectEvents, type ProjectTabOriginEvent } from "../src/server/projectEvents.js";
import { createUploadIngress } from "../src/server/uploadIngress.js";
import { createTabContextStore } from "../src/server/tabContext.js";
import { createFakeProject, createFakeProjects, type FakeRoot } from "./support/fakeRootChannel.js";
import {
  createChatComposerHandlers,
  type ChatComposerHandlers,
} from "../src/server/handlers/chatComposer.js";
import type { ChatComposerHandlersCtx } from "../src/server/handlers/chatComposerCtx.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

const PROJECT = "p1";
const CHAT = { kind: "chat" as const, projectId: PROJECT, chatId: "chat-1" };

type FixtureOptions = {
  roots?: readonly FakeRoot[];
  modelFavorites?: boolean;
  maxPromptFrameBytes?: number;
  mintActionId?: () => string;
};

type Fixture = {
  handlers: ChatComposerHandlers;
  frames: unknown[];
  raised: UserMessage[];
  cleared: string[];
  logs: string[];
  ingressPosts: unknown[];
  refusals: string[];
  attachments: string[];
  favoriteSets: ModelFavoriteSetInput[];
  published: ProjectTabOriginEvent[];
  publishes(): number;
  viewContext: ReturnType<typeof createViewContext>;
  flush(): Promise<void>;
};

function fixture(options: FixtureOptions = {}): Fixture {
  const project = createFakeProject(PROJECT, options.roots ?? [{ chatId: "chat-1" }], {
    ...(options.mintActionId !== undefined ? { mintActionId: options.mintActionId } : {}),
  });
  const projects = createFakeProjects(project);
  const viewContext = createViewContext();
  const tabContext = createTabContextStore({ projectId: PROJECT }).mint();
  const bytes = createByteOwnership({ runtimeTag: "8e2c0de1" });
  const frames: unknown[] = [];
  const raised: UserMessage[] = [];
  const cleared: string[] = [];
  const center = {
    raise: (code: string, scope: unknown, params: unknown, opts: { key?: string } | undefined) => {
      raised.push({ code, scope, text: "", key: opts?.key ?? code } as unknown as UserMessage);
      return undefined;
    },
    clear: (key: string) => { cleared.push(key); return true; },
  } as unknown as MessageCenter;
  const logs: string[] = [];
  const ingressPosts: unknown[] = [];
  const refusals: string[] = [];
  const attachments: string[] = [];
  const favoriteSets: ModelFavoriteSetInput[] = [];
  const published: ProjectTabOriginEvent[] = [];
  const events = createProjectEvents();
  events.subscribe(PROJECT, event => { if (event.t === "tab/origin") published.push(event); });
  const pending: Promise<unknown>[] = [];
  let publishes = 0;
  const favorites: ModelFavoritesStore = {
    load: async () => {},
    state: () => ({ state: "ready" }),
    forAgent: () => ({}),
    set: async input => {
      favoriteSets.push(input);
      return { ok: true };
    },
    flush: async () => {},
  };
  const ingress = createUploadIngress({
    bytes: () => bytes,
    hasChat: () => true,
    capabilities: () => null,
    post: message => { ingressPosts.push(message); },
    log: collectLog((line) => { logs.push(`ingress: ${line}`); }),
  });
  const runtimeOf = (projectId: string) => {
    const runtime = projects.get(projectId);
    if (runtime === undefined) throw new Error("unknown project");
    return runtime;
  };
  const ctx: ChatComposerHandlersCtx = {
    deps: {
      projects,
      projectEvents: events,
      ...(options.modelFavorites === true ? { modelFavorites: favorites } : {}),
      ...(options.maxPromptFrameBytes !== undefined ? { maxPromptFrameBytes: options.maxPromptFrameBytes } : {}),
    },
    ingress,
    send: message => { frames.push(message); },
    post: message => { frames.push(message); },
    log: collectLog((line) => { logs.push(line); }),
    runSafely: (_label, work) => { pending.push(work); },
    authorizedRuntime: runtimeOf,
    publishRoots: () => { publishes += 1; },
    state: { rootsPresentation: undefined as never, viewContext, context: tabContext, lease: "active", focusedChatId: "chat-1" },
    favoritesFor: () => ({}),
    centerOf: () => center,
    tabId: "tab-composer",
    refuseSend: (_envelope, reason) => { refusals.push(reason); },
    postAttachments: chatId => { attachments.push(chatId); },
    entryOf: chatId => projects.get(PROJECT)?.application()?.registry.get(chatId),
    descriptorOf: draft => ({ id: draft.id, name: draft.name, kind: "file", ...(draft.size !== undefined ? { size: draft.size } : {}) }),
    deliverSettledReceipt: () => {},
    receiptOf: record => projectReceipts([record])[0]!,
    submissionIdentity: (runtime, chatId) => ({ runtimeId: "r", projectId: runtime.projectId, chatId, tabId: tabContext.token }),
  };
  return {
    handlers: createChatComposerHandlers(ctx),
    frames,
    raised,
    cleared,
    logs,
    ingressPosts,
    refusals,
    attachments,
    favoriteSets,
    published,
    publishes: () => publishes,
    viewContext,
    flush: async () => { await Promise.all(pending); },
  };
}

describe("8E2 chatComposer handlers", () => {
  it("chat/draft writes and clears this connection's draft and republishes roots", () => {
    const fx = fixture();
    fx.viewContext.select({ kind: "chat", chatId: "chat-1" });
    fx.handlers.handle({
      command: "chat/draft",
      target: CHAT,
      intent: { command: "chat/draft", chatId: "chat-1", text: "hello" },
    }, {});
    assert.equal(fx.viewContext.displayStore.draftOf("chat-1"), "hello");
    assert.equal(fx.publishes(), 1);
    fx.handlers.handle({
      command: "chat/draft",
      target: CHAT,
      intent: { command: "chat/draft", chatId: "chat-1", text: "" },
    }, {});
    assert.equal(fx.viewContext.displayStore.draftOf("chat-1"), "");
  });

  it("chat/draft logs an unknown chat", () => {
    const fx = fixture({ roots: [] });
    fx.handlers.handle({
      command: "chat/draft",
      target: { kind: "chat", projectId: PROJECT, chatId: "gone" },
      intent: { command: "chat/draft", chatId: "gone", text: "x" },
    }, {});
    assert.match(fx.logs.join("\n"), /for an unknown chat/);
  });

  it("ingests a client file and a pasted image through the ingress", async () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "chat/attach-client-file",
      target: CHAT,
      intent: { command: "chat/attach-client-file", chatId: "chat-1", bytesBase64: "aGk=", name: "a.txt" },
    }, {});
    fx.handlers.handle({
      command: "chat/attach-paste-image",
      target: CHAT,
      intent: { command: "chat/attach-paste-image", chatId: "chat-1", bytesBase64: "aGk=", mime: "image/png" },
    }, {});
    await fx.flush();
    assert.doesNotMatch(fx.logs.join("\n"), /unknown chat/);
    assert.ok(fx.ingressPosts.some(frame => (frame as { t?: unknown }).t === "chat-attachments"));
  });

  it("refuses every attach command for an unknown chat", () => {
    const fx = fixture({ roots: [] });
    const target = { kind: "chat" as const, projectId: PROJECT, chatId: "gone" };
    fx.handlers.handle({
      command: "chat/attach-client-file",
      target,
      intent: { command: "chat/attach-client-file", chatId: "gone", bytesBase64: "aGk=", name: "a.txt" },
    }, {});
    fx.handlers.handle({
      command: "chat/attach-paste-image",
      target,
      intent: { command: "chat/attach-paste-image", chatId: "gone", bytesBase64: "aGk=" },
    }, {});
    fx.handlers.handle({
      command: "chat/attach-remove",
      target,
      intent: { command: "chat/attach-remove", chatId: "gone", attachmentId: "a-1" },
    }, {});
    assert.equal(fx.logs.filter(line => /for an unknown chat/.test(line)).length, 3);
  });

  it("chat/attach-paste-uri answers the pure refusal with a composer field message (4F)", () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "chat/attach-paste-uri",
      target: CHAT,
      intent: { command: "chat/attach-paste-uri", chatId: "chat-1", uri: "file:///x" },
    }, {});
    assert.deepEqual(fx.frames, [{ t: "attachment-refused", chatId: "chat-1", reason: "uri-only" }]);
    const message = fx.raised.find((m) => m.code === "attachment.uri-only")!;
    assert.deepEqual(message.scope, { kind: "field", chatId: "chat-1", field: "composer" });
    assert.equal(message.key, "attachment-refused:chat-1:tab:tab-composer", "keyed for the acting tab");
  });

  it("a refused paste stays until the next attach retires it", () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "chat/attach-paste-uri",
      target: CHAT,
      intent: { command: "chat/attach-paste-uri", chatId: "chat-1", uri: "file:///x" },
    }, {});
    assert.equal(fx.cleared.length, 0, "nothing withdraws it by itself");
    fx.handlers.handle({
      command: "chat/attach-client-file",
      target: CHAT,
      intent: { command: "chat/attach-client-file", chatId: "chat-1", bytesBase64: "aGk=", name: "a.txt" },
    }, {});
    assert.ok(fx.cleared.includes("attachment-refused:chat-1:tab:tab-composer"), "the next attach retires the refusal");
  });

  it("chat/attach-remove logs an unknown id through the ingress", () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "chat/attach-remove",
      target: CHAT,
      intent: { command: "chat/attach-remove", chatId: "chat-1", attachmentId: "a-1" },
    }, {});
    assert.match(fx.logs.join("\n"), /unknown attachment id/);
  });

  it("chat/queue-remove and queue-clear act on the live FIFO and log unknown chats", () => {
    const fx = fixture({ roots: [{ chatId: "chat-1", queued: ["q-1"] }] });
    fx.handlers.handle({
      command: "chat/queue-remove",
      target: CHAT,
      intent: { command: "chat/queue-remove", chatId: "chat-1", id: "q-1" },
    }, {});
    fx.handlers.handle({ command: "chat/queue-clear", target: CHAT, intent: { command: "chat/queue-clear", chatId: "chat-1" } }, {});
    assert.deepEqual(fx.logs, []);

    fx.handlers.handle({
      command: "chat/queue-remove",
      target: { kind: "chat", projectId: PROJECT, chatId: "gone" },
      intent: { command: "chat/queue-remove", chatId: "gone", id: "q-1" },
    }, {});
    assert.match(fx.logs.join("\n"), /for an unknown chat/);
  });

  it("chat/queue-show answers present with full text, absent for unknown ids/chats, and never pushes queue state", () => {
    const fx = fixture({ roots: [{ chatId: "chat-1", queued: ["q-1"] }] });
    fx.handlers.handle({
      command: "chat/queue-show",
      target: CHAT,
      intent: { command: "chat/queue-show", chatId: "chat-1", id: "q-1" },
    }, {});
    assert.deepEqual(fx.frames, [
      { t: "queued-prompt-text", chatId: "chat-1", id: "q-1", status: "present", text: "queued-q-1" },
    ]);
    fx.frames.length = 0;
    fx.handlers.handle({
      command: "chat/queue-show",
      target: CHAT,
      intent: { command: "chat/queue-show", chatId: "chat-1", id: "q-forged" },
    }, {});
    fx.handlers.handle({
      command: "chat/queue-show",
      target: { kind: "chat", projectId: PROJECT, chatId: "gone" },
      intent: { command: "chat/queue-show", chatId: "gone", id: "q-1" },
    }, {});
    assert.deepEqual(fx.frames, [
      { t: "queued-prompt-text", chatId: "chat-1", id: "q-forged", status: "absent" },
      { t: "queued-prompt-text", chatId: "gone", id: "q-1", status: "absent" },
    ]);
    assert.equal(fx.frames.some((frame) => (frame as { t?: string }).t === "queued-prompts"), false,
      "queue-show never pushes queued-prompts");
  });

  it("chat/option-select answers through the aggregate and logs an unknown chat", async () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "chat/option-select",
      target: CHAT,
      intent: { command: "chat/option-select", chatId: "chat-1", configId: "model", value: "b" },
    }, {});
    await fx.flush();
    assert.deepEqual(fx.frames, []);

    fx.handlers.handle({
      command: "chat/option-select",
      target: { kind: "chat", projectId: PROJECT, chatId: "gone" },
      intent: { command: "chat/option-select", chatId: "gone", configId: "model", value: "b" },
    }, {});
    await fx.flush();
    assert.match(fx.logs.join("\n"), /for an unknown chat/);
  });

  it("chat/option-favorite persists then publishes, and refuses without a store", async () => {
    const fx = fixture({ modelFavorites: true });
    const settled = await fx.handlers.handle({
      command: "chat/option-favorite",
      target: CHAT,
      intent: { command: "chat/option-favorite", chatId: "chat-1", configId: "model", value: "b", favorite: true },
    }, {});
    assert.equal(settled, undefined);
    assert.deepEqual(fx.favoriteSets, [{ projectId: PROJECT, agentName: "agent", configId: "model", value: "b", favorite: true }]);
    assert.deepEqual(fx.published, [], "favorites publish the model-favorites event, not tab/origin");

    const noStore = fixture();
    const refused = noStore.handlers.handle({
      command: "chat/option-favorite",
      target: CHAT,
      intent: { command: "chat/option-favorite", chatId: "chat-1", configId: "model", value: "b", favorite: true },
    }, {});
    assert.deepEqual(refused, {
      ok: false,
      failure: {
        code: "favorite.not-saved",
        params: { reason: "unavailable" },
        scope: { kind: "field", chatId: "chat-1", field: "option:model" },
        key: "favorite-not-saved:chat-1:tab:tab-composer",
      },
    });
    assert.deepEqual(noStore.frames, [], "no legacy display frame");
  });

  it("chat/anchor and child/viewport store this connection's viewport", () => {
    const fx = fixture();
    fx.handlers.handle({
      command: "chat/anchor",
      target: CHAT,
      intent: { command: "chat/anchor", chatId: "chat-1", anchorItemId: "item-1", pinned: true },
    }, {});
    assert.deepEqual(fx.viewContext.viewportOf("chat-1"), { kind: "present", anchorItemId: "item-1", pinned: true });
    fx.handlers.handle({
      command: "child/viewport",
      target: CHAT,
      payload: { childId: "child-1", anchorItemId: "item-2", pinned: false },
    }, {});
    assert.deepEqual(fx.viewContext.viewportOf("chat-1", "child-1"), { kind: "present", anchorItemId: "item-2", pinned: false });
  });

  it("chat/send refuses an unknown chat and an exhausted action counter", () => {
    const unknown = fixture({ roots: [] });
    unknown.handlers.handle({
      command: "chat/send",
      target: { kind: "chat", projectId: PROJECT, chatId: "gone" },
      intent: { command: "chat/send", chatId: "gone", text: "hi" },
    }, {});
    assert.deepEqual(unknown.refusals, ["unknown-chat"]);

    const exhausted = fixture({ mintActionId: () => "counter-exhausted" });
    exhausted.handlers.handle({
      command: "chat/send",
      target: CHAT,
      intent: { command: "chat/send", chatId: "chat-1", text: "hi" },
    }, {});
    assert.deepEqual(exhausted.refusals, ["counter-exhausted"]);
  });
});
