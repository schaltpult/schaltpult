// Typed PanelCloseCtx fixture shared by closeQueuedPrompts and panelCloseCancel.
// Builds a complete real coordinator/display/deps substrate; tests override
// only the seams they observe.
import type { ChatAggregate } from "../../src/chat/chatTypes.js";
import type { ChatRegistryEntry } from "../../src/chat/chatRegistry.js";
import { createChatOpRouter } from "../../src/chat/chatRegistry.js";
import type { ChatDisplayStore } from "../../src/wire/panelState.js";
import { createChatDisplayStore, initialPanelFlow } from "../../src/wire/panelState.js";
import type { PanelViewName } from "../../src/wire/intentValidator.js";
import type { HostMessage } from "../../src/wire/protocol.js";
import type { PanelDeps } from "../../src/vscode/panelTypes.js";
import { createPanelClose, type PanelCloseCtx } from "../../src/vscode/panelClose.js";
import { createOverviewCoordinator, type OverviewCoordinator } from "../../src/agentOverview/coordinator.js";
import { createProjectFacts } from "../../src/application/projectFacts.js";
import { captureChatStop, createStopGuard } from "../../src/application/stopGuard.js";
import { fixturePanelService } from "./chatServiceFixture.js";
import { hostDepsStub, registryStub } from "./panelStubs.js";
import { noopLog } from "../../src/util/log.js";

export type PanelCloseFixtureOptions = {
  chatId?: string;
  chat: ChatAggregate;
  coordinator: Partial<OverviewCoordinator>;
  stopGuard?: PanelCloseCtx["stopGuard"];
  stopCaptureOf?: PanelCloseCtx["stopCaptureOf"];
  display?: Partial<ChatDisplayStore>;
  draft?: string;
  uiView?: PanelViewName;
  uiChatId?: string;
  focusedChatId?: string;
  posts?: HostMessage[];
  closeConversation?: (chatId: string) => Promise<void>;
  extraDeps?: Partial<PanelDeps>;
  extra?: Partial<PanelCloseCtx>;
};

export function panelCloseFixture(options: PanelCloseFixtureOptions) {
  const chatId = options.chatId ?? "c";
  const entry: ChatRegistryEntry = { chatId, agentName: "a", cwd: "/w", chat: options.chat };
  const registry = registryStub({
    get: (id) => (id === chatId ? entry : undefined),
    all: () => [entry],
    focus: () => entry,
    focused: () => entry,
  });
  const stopGuard = options.stopGuard ?? createStopGuard();
  const posts = options.posts ?? [];
  let closedCount = 0;
  const closeConversation: PanelDeps["chatService"]["closeConversation"] = async (id) => {
    closedCount += 1;
    await options.closeConversation?.(id);
    return { status: "closed", chatId: id };
  };
  const baseDisplay = createChatDisplayStore();
  const display: ChatDisplayStore = {
    ...baseDisplay,
    draftOf: () => options.draft ?? "",
    ...options.display,
  };
  const facts = createProjectFacts({ attach: () => () => {} });
  const opRouter = createChatOpRouter(() => undefined);
  const baseCoordinator = createOverviewCoordinator({
    registry,
    facts,
    opRouter,
    displayStore: display,
    agentDisplayName: (name) => name,
  });
  const coordinator: OverviewCoordinator = { ...baseCoordinator, ...options.coordinator };
  const service = fixturePanelService({
    registry,
    catalog: () => [],
    consent: { has: () => true, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() },
    resolveCwd: async () => ({ dir: "/w" }),
    createHostDeps: () => hostDepsStub(),
    log: noopLog,
  });
  const { attach: _attach, ...chatService } = service.chatService;
  const deps: PanelDeps = {
    registry,
    setTurnInProgress: () => undefined,
    log: noopLog,
    chatService: { ...chatService, closeConversation },
    facts: service.facts,
    catalog: () => [],
    consent: { has: () => true, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() },
    confirm: { confirm: async () => false },
    ...options.extraDeps,
  };
  const ctx: PanelCloseCtx = {
    deps,
    stopGuard,
    coordinator,
    recoveryState: { pendingNewSessionChatId: undefined, restartRefusalPosted: false },
    display,
    opRouter,
    statusSink: { raise: () => undefined, clear: () => false },
    STATUS_ID: "panel",
    panelInitiatedClose: new Set<string>(),
    flow: () => initialPanelFlow,
    stopCaptureOf: options.stopCaptureOf ?? ((id, e) =>
      captureChatStop(id, e.chat, options.draft ? { kind: "present", text: options.draft } : { kind: "absent" })),
    ui: () => ({
      view: options.uiView ?? "show-chat",
      chatId: options.uiChatId ?? chatId,
    }),
    focusedChatId: () => options.focusedChatId ?? "",
    post: (frame) => { posts.push(frame); },
    displayTitle: (_id, agentName) => agentName || "Title",
    clearAttachmentMessages: () => undefined,
    logError: () => 1,
    refreshWelcome: () => undefined,
    focusChat: () => undefined,
    showWelcome: () => undefined,
    ...options.extra,
  };
  return {
    ctx,
    stopGuard,
    posts,
    close: createPanelClose(ctx),
    closed: () => closedCount,
  };
}
