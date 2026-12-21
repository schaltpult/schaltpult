// Extracted from ./handlersTab.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E3 (R-1): fake-ctx unit tests for the tab duplicate/clone and webview-ready
// handler module. A real one-use ticket store drives the two-phase duplicate;
// the ready handshake's bind/restore/re-present/refusal arms are pinned with a
// typed fake ctx.


import { createChatViewPresenter } from "../src/presentation/chatViewPresenter.js";
import { createViewContext, type ChatViewContext } from "../src/application/viewContext.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import { createCloneTickets } from "../src/server/cloneTickets.js";
import {
  createTabHandlers,
  type ClonePayload,
  type TabHandlersCtx,
} from "../src/server/handlers/tab.js";
import { createTabContextStore } from "../src/server/tabContext.js";
import type { ConsentPending } from "../src/server/handlers/launchConsent.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import { createFakeProject, createFakeProjects, type FakeProject } from "./support/fakeRootChannel.js";

type TabAuthorized = Extract<AuthorizedCommand, { command: "tab/duplicate" | "tab/clone" | "webview/ready" }>;

type Harness = {
  project: FakeProject;
  sent: unknown[];
  posted: unknown[];
  logs: string[];
  presented: string[];
  presentedChildren: Array<{ chatId: string; childId: string }>;
  resumed: string[];
  receipts: number;
  welcome: number;
  bound: string[];
  unbound: number;
  resumeTokens: Array<string | undefined>;
  broadcasts: boolean[];
  surfaces: string[];
  interactions: string[];
  authCards: string[];
  viewContext: ChatViewContext;
  setView(next: PanelHostState["view"]): void;
  setFocus(next: string): void;
  setBound(next: string | undefined): void;
  setResolution(next: { resumed: boolean } | undefined): void;
  setHoldsNoState(next: boolean): void;
  setDisplayedChild(next: { chatId: string; childId: string } | undefined): void;
  setLease(next: "active" | "disconnected" | "superseded"): void;
  setBindingFrozen(next: boolean): void;
  revokeSource(): void;
  handle(authorized: TabAuthorized, envelope?: Record<string, unknown>): void;
};

type View = PanelHostState["view"];

function harness(options: { projects?: ReturnType<typeof createFakeProjects>; project?: FakeProject } = {}): Harness {
  const project = options.project ?? createFakeProject("p1", [{ chatId: "chat-1" }]);
  const projects = options.projects ?? createFakeProjects(project);
  const tickets = createCloneTickets<ClonePayload>({ ttlMs: 60_000 });
  const tabContext = createTabContextStore({ projectId: "p1" }).mint();
  const viewContext = createViewContext();
  const sent: unknown[] = [];
  const posted: unknown[] = [];
  const logs: string[] = [];
  const presented: string[] = [];
  const presentedChildren: Harness["presentedChildren"] = [];
  const resumed: string[] = [];
  const bound: string[] = [];
  const resumeTokens: Array<string | undefined> = [];
  const broadcasts: boolean[] = [];
  const surfaces: string[] = [];
  const interactions: string[] = [];
  const authCards: string[] = [];
  let boundProjectId: string | undefined;
  let resolution: { resumed: boolean } | undefined;
  let holdsNoState = true;
  let displayedChild: { chatId: string; childId: string } | undefined;
  let receipts = 0;
  let welcome = 0;
  let unbound = 0;
  let bindingFrozen = false;
  let pendingResumeToken: string | undefined;
  let receivesProjectBroadcasts = false;
  // Accessors keep the old setters' observation: every assignment is recorded.
  const state: TabHandlersCtx["state"] = {
    lease: "active",
    view: "welcome" satisfies View,
    focusedChatId: "",
    viewContext,
    context: tabContext,
    get boundProjectId() { return boundProjectId; },
    set boundProjectId(next) { boundProjectId = next; },
    get pendingResumeToken() { return pendingResumeToken; },
    set pendingResumeToken(next) { pendingResumeToken = next; resumeTokens.push(next); },
    get receivesProjectBroadcasts() { return receivesProjectBroadcasts; },
    set receivesProjectBroadcasts(next) { receivesProjectBroadcasts = next; broadcasts.push(next); },
    get displayedChild() { return displayedChild; },
    rootsPresentation: undefined,
  };
  const ctx = {
    deps: { projects },
    cloneTickets: tickets,
    tabId: "tab-1",
    presenter: createChatViewPresenter(),
    send: message => { sent.push(message); },
    post: message => { posted.push(message); },
    log: line => { logs.push(line); },
    state,
    bindProject: projectId => {
      bound.push(projectId);
      if (!bindingFrozen) boundProjectId = projectId;
      return resolution;
    },
    unbindProject: () => { unbound += 1; if (!bindingFrozen) boundProjectId = undefined; },
    holdsNoProjectState: () => holdsNoState,
    setSurface: surface => { surfaces.push(surface.kind); },
    postWelcome: () => { welcome += 1; },
    presentLiveChat: (_runtime, _application, chatId) => { presented.push(chatId); },
    presentChild: (_runtime, _application, chatId, childId) => { presentedChildren.push({ chatId, childId }); },
    draftOfChat: () => ({ kind: "absent", revision: 0 }),
    consentPending: () => undefined,
    consentMessage: (_runtime, pending): { t: "view"; view: "consent"; chatId: string; agentName: string; displayName: string; command: string; args: string[]; localCodeWarning: string; npxNote: string | null } => ({
      t: "view",
      view: "consent",
      chatId: pending.chatId,
      agentName: pending.agentName,
      displayName: pending.agentName,
      command: pending.agentDefinition.command,
      args: pending.agentDefinition.args,
      localCodeWarning: "",
      npxNote: null,
    }),
    postReceipts: () => { receipts += 1; },
    resumeSurface: (_runtime, _application, mountedChatId) => { resumed.push(mountedChatId ?? ""); },
    headerOf: () => null,
    cachedOptionsFor: () => undefined,
    cachedCommandsFor: () => undefined,
    viewportExtras: () => ({}),
    postInteractions: chatId => { interactions.push(chatId); },
    postAuthCard: chatId => { authCards.push(chatId); },
  } satisfies TabHandlersCtx;
  return {
    project,
    sent,
    posted,
    logs,
    presented,
    presentedChildren,
    resumed,
    get receipts() { return receipts; },
    get welcome() { return welcome; },
    bound,
    get unbound() { return unbound; },
    resumeTokens,
    broadcasts,
    surfaces,
    interactions,
    authCards,
    viewContext,
    setView: next => { state.view = next; },
    setFocus: next => { state.focusedChatId = next; },
    setBound: next => { boundProjectId = next; },
    setResolution: next => { resolution = next; },
    setHoldsNoState: next => { holdsNoState = next; },
    setDisplayedChild: next => { displayedChild = next; },
    setLease: next => { state.lease = next; },
    setBindingFrozen: next => { bindingFrozen = next; },
    revokeSource: () => { tickets.revokeSource("tab-1"); },
    handle: createTabHandlers(ctx).handle,
  };
}

describe("tab handlers (8E3)", () => {

  it("rejects a command outside the tab family at compile time", () => {
    const h = harness();
    const foreign: Extract<AuthorizedCommand, { command: "roots/ack" }> = {
      command: "roots/ack",
      target: { kind: "read", projectId: "p1", chatId: "chat-1", revision: 1 },
    };
    // @ts-expect-error roots/ack is not a tab command
    h.handle(foreign, {});
  });
});
