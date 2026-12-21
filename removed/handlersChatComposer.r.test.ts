// Extracted from ./handlersChatComposer.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E2 (R-1): chat composer/attachment/queue/option/anchor/send handler unit
// tests through a fake ctx. The chat/send success path needs the real
// acceptance service and is covered by the existing channel suites.

import assert from "node:assert/strict";
import { createByteOwnership } from "../src/application/byteOwnership.js";
import { projectReceipts } from "../src/application/submissionReceipts.js";
import { createViewContext } from "../src/application/viewContext.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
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
  type ChatComposerHandlersCtx,
} from "../src/server/handlers/chatComposer.js";

type Authorized<C extends AuthorizedCommand["command"]> = Extract<AuthorizedCommand, { command: C }>;

const PROJECT = "p1";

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
    log: line => { logs.push(`ingress: ${line}`); },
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
    log: line => { logs.push(line); },
    runSafely: (_label, work) => { pending.push(work); },
    authorizedRuntime: runtimeOf,
    publishRoots: () => { publishes += 1; },
    state: { viewContext, context: tabContext, lease: "active", focusedChatId: "chat-1" },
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

  it("rejects a command outside the family at compile time", () => {
    const fx = fixture();
    const outside: Authorized<"settings/read"> = {
      command: "settings/read",
      target: { kind: "settings", projectId: PROJECT },
    };
    // @ts-expect-error settings/read is outside the chat-composer family
    fx.handlers.handle(outside, {});
    assert.ok(fx.handlers);
  });
});
