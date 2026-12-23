// 8E3 (R-1): fake-ctx unit tests for the tab duplicate/clone and webview-ready
// handler module. A real one-use ticket store drives the two-phase duplicate;
// the ready handshake's bind/restore/re-present/refusal arms are pinned with a
// typed fake ctx.

import assert from "node:assert/strict";
import { createChatViewPresenter } from "../src/presentation/chatViewPresenter.js";
import { createViewContext, type ChatViewContext, type ViewSelection } from "../src/application/viewContext.js";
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
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


type TabAuthorized = Extract<AuthorizedCommand, { command: "tab/duplicate" | "tab/clone" | "tab/release" | "webview/ready" }>;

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
  released: number;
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
  let released = 0;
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
    log: collectLog(line => { logs.push(line); }),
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
    consentMessage: (_runtime, pending): { t: "view"; view: "consent"; chatId: string; agentName: string; displayName: string; command: string; args: string[]; envKeys: string[]; localCodeWarning: string; npxNote: string | null } => ({
      t: "view",
      view: "consent",
      chatId: pending.chatId,
      agentName: pending.agentName,
      displayName: pending.agentName,
      command: pending.agentDefinition.command,
      args: pending.agentDefinition.args ?? [],
      envKeys: [],
      localCodeWarning: "",
      npxNote: null,
    }),
    restoreChild: (_runtime, _application, chatId, childId) => {
      presentedChildren.push({ chatId, childId });
    },
    release: () => { released += 1; },
    postReceipts: () => { receipts += 1; },
    resumeSurface: (_runtime, _application, mountedChatId) => { resumed.push(mountedChatId ?? ""); },
    headerOf: () => null,
    cachedOptionsFor: () => undefined,
    cachedCommandsFor: () => undefined,
    hiddenOptionsOf: () => undefined,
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
    get released() { return released; },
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

function duplicateTarget(projectId = "p1"): Extract<TabAuthorized["target"], { kind: "duplicate" }> {
  return { kind: "duplicate", projectId };
}

function cloneTarget(ticket: string): Extract<TabAuthorized["target"], { kind: "clone" }> {
  return { kind: "clone", projectId: null, ticket };
}

function readyTarget(projectId: string | null): Extract<TabAuthorized["target"], { kind: "connection" }> {
  return { kind: "connection", projectId };
}

function readyCommand(projectId: string | null): Extract<TabAuthorized, { command: "webview/ready" }> {
  return { command: "webview/ready", target: readyTarget(projectId), intent: { command: "webview/ready" } };
}

function ticketsOf(frames: unknown[]): string[] {
  return frames.flatMap(frame => {
    if (typeof frame !== "object" || frame === null) return [];
    const candidate = frame as { t?: unknown; ticket?: unknown };
    return candidate.t === "tab/clone-ticket" && typeof candidate.ticket === "string" ? [candidate.ticket] : [];
  });
}

describe("tab handlers (8E3)", () => {
  it("tab/duplicate mints one ticket from this connection's own context", () => {
    const h = harness();
    h.handle({ command: "tab/duplicate", target: duplicateTarget() });
    assert.equal(ticketsOf(h.sent).length, 1);
  });

  it("tab/clone adopts the ticket, binds the project and presents the copied chat", () => {
    const h = harness();
    h.viewContext.select({ kind: "chat", chatId: "chat-1" } satisfies ViewSelection);
    h.handle({ command: "tab/duplicate", target: duplicateTarget() });
    const ticket = ticketsOf(h.sent)[0]!;
    h.handle({ command: "tab/clone", target: cloneTarget(ticket) });
    assert.deepEqual(h.bound, ["p1"]);
    assert.deepEqual(h.broadcasts, [true]);
    assert.deepEqual(h.presented, ["chat-1"]);
  });

  it("tab/clone answers an invalid ticket without touching state", () => {
    const h = harness();
    h.handle({ command: "tab/clone", target: cloneTarget("not-a-ticket") });
    assert.equal(h.bound.length, 0);
    assert.deepEqual(h.sent, [{ t: "tab/clone-refused", reason: "foreign" }]);
  });

  it("tab/clone refuses a ticket minted for a project this server no longer holds", () => {
    const h = harness();
    h.handle({ command: "tab/duplicate", target: duplicateTarget("p2") });
    const ticket = ticketsOf(h.sent)[0]!;
    h.handle({ command: "tab/clone", target: cloneTarget(ticket) });
    assert.equal(h.bound.length, 0);
    assert.deepEqual(h.sent.filter(frame => (frame as { t?: string }).t === "tab/clone-refused"), [
      { t: "tab/clone-refused", reason: "foreign" },
    ]);
  });

  it("tab/duplicate's source notification is silent on a displaced connection", () => {
    const h = harness();
    h.handle({ command: "tab/duplicate", target: duplicateTarget() });
    const before = h.sent.length;
    h.setLease("disconnected");
    h.revokeSource();
    assert.equal(h.sent.length, before);
  });

  it("webview/ready refuses a restore when the connection is bound to another project", () => {
    const h = harness();
    h.setBound("p2");
    h.setBindingFrozen(true);
    h.handle(readyCommand("p1"), { restoreChatId: "chat-1" });
    assert.ok(h.logs.some(line => line.includes("restore refused")));
    assert.deepEqual(h.presented, []);
  });

  it("webview/ready binds a fresh project and re-presents its latest live chat", () => {
    const h = harness();
    h.handle(readyCommand("p1"), {});
    assert.deepEqual(h.resumeTokens, [undefined, undefined]);
    assert.deepEqual(h.bound, ["p1"]);
    assert.deepEqual(h.presented, ["chat-1"]);
  });

  it("webview/ready resumes the recorded surface and pushes one receipt set", () => {
    const h = harness();
    h.setResolution({ resumed: true });
    h.handle(readyCommand("p1"), { mountedChatId: "chat-1" });
    assert.deepEqual(h.resumed, ["chat-1"]);
    assert.equal(h.receipts, 1);
  });

  it("webview/ready refuses to rebind a connection that holds another project", () => {
    const h = harness();
    h.setBound("p2");
    h.setHoldsNoState(false);
    h.handle(readyCommand("p1"), {});
    assert.equal(h.unbound, 0);
    assert.equal(h.logs.length, 1);
  });

  it("webview/ready restores a live chat and notices a retired one", () => {
    const live = harness();
    live.handle(readyCommand("p1"), { restoreChatId: "chat-1" });
    assert.deepEqual(live.presented, ["chat-1"]);
    const retired = harness();
    retired.handle(readyCommand("p1"), { restoreChatId: "ghost" });
    assert.equal((retired.posted[0] as { t?: string }).t, "notice");
  });

  it("webview/ready shows the chat and subagent to open instead of the recorded surface", () => {
    const h = harness();
    h.setResolution({ resumed: true });
    h.handle(readyCommand("p1"), { openChatId: "chat-1", openChildId: "child-1" });
    assert.deepEqual(h.presented, ["chat-1"]);
    assert.deepEqual(h.presentedChildren, [{ chatId: "chat-1", childId: "child-1" }]);
    assert.deepEqual(h.resumed, [], "the recorded chat is never shown on the way");
    assert.equal(h.receipts, 1);
  });

  it("webview/ready says that the chat to open is gone and shows the recorded surface", () => {
    const h = harness();
    h.setResolution({ resumed: true });
    h.handle(readyCommand("p1"), { openChatId: "ghost" });
    assert.deepEqual(h.presented, []);
    assert.equal(h.resumed.length, 1);
    assert.equal((h.posted[0] as { t?: string }).t, "notice");
  });

  it("tab/release ends the connection", () => {
    const h = harness();
    h.handle({ command: "tab/release", target: { kind: "release", projectId: "p1" } }, {});
    assert.equal(h.released, 1);
  });

  it("webview/ready reloadRestore returns to the launcher", () => {
    const h = harness();
    h.handle(readyCommand("p1"), { reloadRestore: true });
    assert.equal(h.welcome, 1);
    assert.deepEqual(h.surfaces, ["launcher"]);
  });

  it("webview/ready re-presents the displayed child instead of the focused root", () => {
    const h = harness();
    h.setBound("p1");
    h.setView("show-child");
    h.setDisplayedChild({ chatId: "chat-1", childId: "child-1" });
    h.handle(readyCommand("p1"), {});
    assert.deepEqual(h.presentedChildren, [{ chatId: "chat-1", childId: "child-1" }]);
  });

  it("webview/ready rehydrates a focused chat's view, snapshot and cards", () => {
    const h = harness();
    h.setBound("p1");
    h.setView("show-chat");
    h.setFocus("chat-1");
    h.handle(readyCommand(null), {});
        const types = h.sent.flatMap(frame => typeof (frame as { t?: unknown }).t === "string" ? [(frame as { t: string }).t] : []);
    assert.ok(types.includes("view"));
    assert.ok(types.includes("snapshot"));
    assert.deepEqual(h.interactions, ["chat-1"]);
    assert.deepEqual(h.authCards, ["chat-1"]);
  });
});
